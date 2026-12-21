import { jstDayKey } from "@/lib/day-key";
import { db } from "@/lib/db";
import { parseAnalyzeReply } from "@/lib/mail/analyze-core";
import { listMailCached, type MailUser } from "@/lib/mail/aide-client";
import type { MailSummary } from "@/lib/mail/contract";

import { dismissedKeys } from "./dismissal";
import { PENDING_MAIL_DAYS, PENDING_MAIL_MAX, PENDING_MAIL_PAGES, dismissalKeys, pendingMailAction, pendingMailTitle, type PendingMail, type PendingMailView } from "./pending-core";

/**
 * 確認待ちの「メールで対応する」（#1422）。**サーバー専用。**
 *
 * **受信トレイの一覧（受信日・件名）を正にする。** 保存済みの分析（`MailAnalysisResult`）は、Gmailで直接アーカイブしたメールでも
 * 残り（削除はMorrowの操作と一覧の取りこぼしだけ）、分析し直しで日時も進むので、分析の行からは「受信トレイにある・最近届いた」を決められない。
 * 一覧は画面（#823）と同じ短期キャッシュを通す。件名はMorrowのDBに残さない（#732）。
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/** `null` は取れなかった。`"unconfigured"` はメールAPIの設定が無い環境（出すものが無い）。 */
async function recentInbox(user: MailUser, since: number): Promise<{ messages: MailSummary[]; partial: boolean } | "unconfigured" | null> {
  const messages: MailSummary[] = [];
  let partial = false;
  let pageToken: string | null = null;
  for (let page = 0; page < PENDING_MAIL_PAGES; page += 1) {
    const result = await listMailCached(user, { view: "inbox", pageToken });
    if (!result.ok) {
      if (page > 0) return { messages, partial: true };
      return result.kind === "unconfigured" ? "unconfigured" : null;
    }
    partial ||= result.value.partial;
    let older = false;
    for (const message of result.value.messages) {
      if (message.receivedAt !== null && message.receivedAt < since) older = true;
      else messages.push(message);
    }
    pageToken = result.value.nextPageToken;
    if (older || !pageToken) break;
  }
  return { messages, partial };
}

export async function loadPendingMails(user: MailUser, now = new Date()): Promise<PendingMailView> {
  try {
    const inbox = await recentInbox(user, now.getTime() - PENDING_MAIL_DAYS * DAY_MS);
    if (!inbox) return { status: "failed" };
    if (inbox === "unconfigured") return { status: "ok", mails: [], partial: false };
    const ids = inbox.messages.map((message) => message.id);
    if (ids.length === 0) return { status: "ok", mails: [], partial: inbox.partial };

    const [analyses, records, links, dismissed] = await Promise.all([
      db.mailAnalysisResult.findMany({ where: { userId: user.id, messageId: { in: ids } }, select: { messageId: true, reply: true } }),
      db.mailFlowRecord.findMany({ where: { userId: user.id, messageId: { in: ids } }, select: { messageId: true, status: true } }),
      db.mailLink.findMany({ where: { userId: user.id, messageId: { in: ids } }, select: { messageId: true } }),
      dismissedKeys(user.id, ids.map(dismissalKeys.mail)),
    ]);
    // 「一覧を開いた」（サブスク）は登録の確認ではないので、対応済みに数えない
    const handled = new Set([...records.filter((r) => r.status !== "opened").map((r) => r.messageId), ...links.map((l) => l.messageId)]);
    const analysisOf = new Map(analyses.map((row) => [row.messageId, row.reply]));
    const today = jstDayKey(now);

    const mails: PendingMail[] = [];
    for (const message of inbox.messages) {
      const key = dismissalKeys.mail(message.id);
      if (handled.has(message.id) || dismissed.has(key)) continue;
      const reply = analysisOf.get(message.id);
      const analysis = reply ? parseAnalyzeReply(reply) : null;
      const action = analysis ? pendingMailAction(analysis, today) : null;
      if (!analysis || !action) continue;
      mails.push({
        id: message.id,
        ...pendingMailTitle(message.subject, analysis.subjectJa),
        summary: analysis.summary.summary,
        from: message.from,
        receivedAt: message.receivedAt,
        ...action,
        key,
      });
      if (mails.length >= PENDING_MAIL_MAX) break;
    }
    return { status: "ok", mails, partial: inbox.partial };
  } catch (error) {
    console.error("[aide-bot] 確認待ちのメールを取得できなかった", error instanceof Error ? error.message : error);
    return { status: "failed" };
  }
}

/** バッジ用の件数。取れなかった回は `null`。 */
export async function countPendingMails(user: MailUser, now = new Date()): Promise<number | null> {
  const view = await loadPendingMails(user, now);
  return view.status === "ok" ? view.mails.length : null;
}
