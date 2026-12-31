import { Prisma } from "@prisma/client";

import { db } from "@/lib/db";
import { subsessionIds } from "@/lib/subsession/store";
import { isHermesProfileOwner } from "@/lib/hermes/profile-owner";
import { createScheduleFromProposal } from "@/lib/hermes/schedule-store";
import { callHermesWriteToolJson, connectedServerFor, McpCallError, previewDeleteEvent, previewDeleteShoppingItem } from "@/lib/mcp/direct-call";
import type { ConnectedServer } from "@/lib/mcp/connections";
import { parseNoteWrite } from "@/lib/note/core";
import { readScheduleNote } from "@/lib/note/server";

import {
  applyEdits,
  buildToolArgs,
  hermesNote,
  idempotencyKeyFor,
  isNoteTool,
  mailIdsOf,
  mailLinkQueryOf,
  needsDeletePreview,
  noteRefOf,
  parseDeletePreview,
  parseProposalEvent,
  parseShoppingDeletePreview,
  PROPOSAL_TTL_MS,
  proposalView,
  readHermesOutcome,
  readProposalArgs,
  RETENTION_DAYS,
  RETRY_SAFE,
  STALE_EXECUTING_MS,
  UNKNOWN_KEEP_MS,
  wireArgsFor,
  withSessionMail,
  type ProposalArgs,
  type ProposalNoteTarget,
  type ProposalView,
  type ToolOutcome,
} from "@/lib/hermes/proposal-core";
import { runMailAction } from "@/lib/mail/action-run";
import { getMail, getMailCached, type MailUser } from "@/lib/mail/aide-client";
import { MAIL_FAILURE_MESSAGES, isMailMessageId, mailAccountKeyOf } from "@/lib/mail/contract";
import { addMailLink, linksForMessage, lookupLinkTarget } from "@/lib/mail/link";
import { markMailHandled } from "@/lib/pending/dismissal";

/**
 * Hermesの提案の保存と実行（#748）。**サーバー専用。** 純粋な部分は `proposal-core.ts`。
 *
 * - `ingestStreamToolStart()`: ストリームの `tool.start` から提案を読み、承認待ちの行を作る（#737のブリッジ・#728のチャットが呼ぶ）
 * - `executeProposal()`: 承認時にもう一度検証し、`pending → executing` を `updateMany` の件数で1回だけ進めた側が実行する
 * - 引数（値）は承認待ち・実行中・結果不明の間だけ持つ。成功・取り下げ・期限切れ・確定した失敗で消す
 * - メールのアーカイブ（#1320）だけはAIDEの道具ではなく、メール画面と同じ `runMailAction()` で実行する。
 *   件名・差出人は保存せず、`withMails()` が表示のたびに持ち主を照合して引く
 * - 移動・予定のメモの置き換え（#1435）は、取り込み時に今のメモを読んでカードに出し、実行の直前にも読み直して
 *   見せたものと違えば置き換えない。メモは引数と同じく承認待ちの間だけ持つ
 * - 定期実行の登録（#1363）もAIDEを呼ばず、Morrow自身のDBへ書く（`schedule-store.ts`）
 * - メールの紐づけ（#1388）もAIDEへは書かない。相手は取り込み時と承認時の2回AIDEから引き直し、`MailLink` へ保存する
 */

const DAY_MS = 24 * 60 * 60 * 1000;
/** 画面に出す履歴の範囲。 */
const LIST_WINDOW_MS = DAY_MS;

function toJson(args: ProposalArgs): Prisma.InputJsonValue {
  return args as unknown as Prisma.InputJsonValue;
}

// ---- 取り込み ----

/** ストリームの道具呼び出しから提案を作る。提案でない・表に無い道具・同じ呼び出しの再取り込みは null。 */
export async function ingestStreamToolStart(input: {
  userId: string;
  sessionId: string;
  callId: string;
  name: unknown;
  args: unknown;
  /** 会話が結ばれたメール（#1284）。家計簿の元メールに使う（#1326）。 */
  mailId?: string | null;
  now?: Date;
}): Promise<ProposalView | null> {
  const event = parseProposalEvent(input.name, input.args);
  if (!event) return null;
  const parsed = withSessionMail(event, input.mailId ?? null);
  const now = input.now ?? new Date();
  const args = parsed.args;

  // 予定・買い物リストの削除は、Morrowが先に dryRun で「消える実物」を引いてカードに出す。取れなければ実行させない。
  if (needsDeletePreview(parsed.tool) && parsed.missing.length === 0) {
    try {
      const server = await connectedServerFor(input.userId, "aide");
      if (!server) throw new Error("AIDE未接続");
      args.preview =
        parsed.tool === "delete_shopping_item"
          ? parseShoppingDeletePreview(await previewDeleteShoppingItem(server, String(args.values.itemId)))
          : parseDeletePreview(
              await previewDeleteEvent(server, {
                eventId: String(args.values.eventId),
                calendarId: String(args.values.calendarId),
                title: String(args.values.title),
              }),
            );
    } catch (error) {
      console.error(`[aide-bot] 削除前の確認（dryRun）に失敗した（${parsed.tool}）`, error instanceof Error ? error.message : error);
    }
    args.previewFailed = args.preview === null;
  }

  // メールの紐づけは、相手をAIDEから引き直してカードに出す。確かめられなければ実行させない（#1388）
  if (parsed.tool === "link_mail" && parsed.missing.length === 0) {
    const query = mailLinkQueryOf(args.values);
    const found = query ? await lookupLinkTarget(input.userId, query) : null;
    if (found?.ok) {
      const { kind, title, dateText, calendarId } = found.target;
      args.linkTarget = { kind, title, dateText, time: found.time };
      args.values = { ...args.values, calendarId };
    } else {
      args.linkError = found?.message ?? "紐づけ先を確認できませんでした。";
    }
  }

  // メモの置き換えは、今のメモを読んでカードに出す。読めなければ実行させない（#1435）
  if (isNoteTool(parsed.tool) && parsed.missing.length === 0) {
    const ref = noteRefOf(parsed.tool, args.values);
    const server = await connectedServerFor(input.userId, "aide").catch(() => null);
    const read = ref && server ? await readScheduleNote(server, ref) : null;
    if (read?.ok) args.noteTarget = { title: read.title, note: read.note };
    else args.noteError = read?.reason ?? "今のメモを確認できませんでした。";
  }

  try {
    const row = await db.hermesProposal.create({
      data: {
        userId: input.userId,
        sessionId: input.sessionId.slice(0, 128),
        callId: input.callId.slice(0, 128),
        tool: parsed.tool,
        status: "pending",
        expiresAt: new Date(now.getTime() + PROPOSAL_TTL_MS),
        idempotencyKey: "pending",
        args: toJson(args),
      },
    });
    const updated = await db.hermesProposal.update({ where: { id: row.id }, data: { idempotencyKey: idempotencyKeyFor(row.id) } });
    return proposalView(updated);
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return null; // 同じ呼び出しは一度だけ
    throw error;
  }
}

// ---- アーカイブの対象の件名 ----

const MAIL_LOOKUP_BATCH = 5;

/** アーカイブの提案へ件名・差出人を足す。1通でも引けないあいだは実行させない（何を片付けるか見えないため）。 */
export async function withMails(user: MailUser, view: ProposalView): Promise<ProposalView> {
  if (!view.mails) return view;
  const mails: NonNullable<ProposalView["mails"]> = [];
  for (let start = 0; start < view.mails.length; start += MAIL_LOOKUP_BATCH) {
    const batch = view.mails.slice(start, start + MAIL_LOOKUP_BATCH).map(async (mail) => {
      try {
        const result = await getMailCached(user, mail.id);
        if (result.ok) return { id: mail.id, subject: result.value.message.subject || "（件名なし）", from: result.value.message.from };
      } catch (error) {
        console.error("[aide-bot] アーカイブの対象を読めなかった", error instanceof Error ? error.message : error);
      }
      return mail;
    });
    mails.push(...(await Promise.all(batch)));
  }
  return { ...view, mails, canExecute: view.canExecute && mails.every((mail) => mail.subject !== null) };
}

/** アーカイブを実行する。AIDEは複数アカウントにまたがる操作を断るので、アカウントごとに分ける。結果が分からなければnull。 */
async function archiveMails(user: MailUser, ids: string[]): Promise<ToolOutcome | null> {
  const groups = new Map<string, string[]>();
  for (const mailId of ids) {
    const key = mailAccountKeyOf(mailId) ?? "";
    groups.set(key, [...(groups.get(key) ?? []), mailId]);
  }
  let done = 0;
  let unclear = false;
  let reason: string | null = null;
  for (const group of groups.values()) {
    // 画面の操作と同じ列・同じ後始末（要約・分析の削除、最近のアーカイブの控え）
    const { result } = await runMailAction(user, { action: "archive", ids: group, labelId: null, markRead: true });
    if (result.ok) done += 1;
    else {
      reason = result.message ?? MAIL_FAILURE_MESSAGES[result.kind];
      if (result.kind === "failed" || result.kind === "unreachable") unclear = true;
    }
  }
  if (done === groups.size) return { kind: "done", code: "mailArchived", targetId: null, reason: null };
  // 何度行っても同じ結果なので、分からない回は引数を残して「もう一度実行」を出す
  if (unclear) return null;
  return { kind: "failed", code: done > 0 ? "mailArchivePartial" : "mailArchiveFailed", targetId: null, reason };
}

// ---- メールの紐づけ ----

/** 持ち主と紐づけ先を確かめ直して `MailLink` へ保存する（AIDEへは書かない）。 */
async function linkMail(user: MailUser, values: ProposalArgs["values"]): Promise<ToolOutcome> {
  const failed = (reason: string): ToolOutcome => ({ kind: "failed", code: "mailLinkFailed", targetId: null, reason });
  const query = mailLinkQueryOf(values);
  if (!query) return failed("入力内容を読めませんでした。");
  const mail = await getMail(user, query.messageId);
  if (!mail.ok) return failed(mail.message ?? MAIL_FAILURE_MESSAGES[mail.kind]);
  const found = await lookupLinkTarget(user.id, query);
  if (!found.ok) return failed(found.message);
  const targetId = query.messageId.length <= 191 ? query.messageId : null;
  const links = await linksForMessage(user.id, query.messageId);
  if (links.some((link) => link.kind === found.target.kind && link.targetId === found.target.targetId)) {
    return { kind: "duplicate", code: "alreadyLinked", targetId, reason: null };
  }
  if (!(await addMailLink(user, query.messageId, found.target, "manual", mail.value.message.rfcMessageId))) return failed("紐づけを保存できませんでした。");
  return { kind: "done", code: "mailLinked", targetId, reason: null };
}

// ---- メモの置き換え ----

/** 読み直してから置き換える。結果が分からなければnull。 */
async function replaceNote(
  server: ConnectedServer,
  tool: "replace_travel_note" | "replace_event_note",
  args: Record<string, unknown>,
  shown: ProposalNoteTarget,
): Promise<ToolOutcome | null> {
  const outcome = (kind: ToolOutcome["kind"], code: string, reason: string | null = null): ToolOutcome => ({ kind, code, targetId: null, reason });
  const ref = noteRefOf(tool, args as ProposalArgs["values"]);
  if (!ref || typeof args.text !== "string") return outcome("failed", "noteRejected");
  const current = await readScheduleNote(server, ref);
  if (!current.ok) return outcome("failed", "noteUnreadable", current.reason);
  if (current.note === args.text) return outcome("duplicate", "noteAlready");
  if (current.note !== shown.note) return outcome("failed", "noteChanged");
  const written = parseNoteWrite(await callHermesWriteToolJson(server, tool, args));
  if (written.status === "unknown") return null;
  return written.status === "done" ? outcome("done", "noteReplaced") : outcome("failed", "noteRejected", written.reason);
}

// ---- 一覧 ----

export async function listProposals(
  userId: string,
  now = new Date(),
  /** 会話で絞る（#1749。本流は分けた会話の分を除き、分けた会話は自分の分だけ）。 */
  scope?: { session: string } | { except: string[] },
): Promise<ProposalView[]> {
  await sweepProposals(now);
  const rows = await db.hermesProposal.findMany({
    where: {
      userId,
      createdAt: { gt: new Date(now.getTime() - LIST_WINDOW_MS) },
      ...(scope ? { sessionId: "session" in scope ? scope.session : { notIn: scope.except } } : {}),
    },
    orderBy: { createdAt: "desc" },
    take: 50,
  });
  return rows.map((row) => proposalView(row)).filter((view): view is ProposalView => view !== null);
}

/** 確認待ち（承認待ちで期限内）の件数。左メニューのバッジ用（#794）。数えるだけで掃除はしない。 */
export async function countPendingProposals(userId: string, now = new Date()): Promise<number> {
  try {
    // 分けた会話（#1749）の分は左メニューの各行に出すので、チャットの件数には入れない
    return await db.hermesProposal.count({ where: { userId, status: "pending", expiresAt: { gt: now }, sessionId: { notIn: await subsessionIds(userId) } } });
  } catch (error) {
    console.error("[aide-bot] 確認待ちの件数を数えられなかった", error instanceof Error ? error.message : error);
    return 0;
  }
}

// ---- 実行 ----

export type ExecuteResult =
  | { ok: true; view: ProposalView }
  | { ok: false; status: number; message: string; view?: ProposalView };

export async function executeProposal(user: MailUser, id: string, edits: unknown, now = new Date()): Promise<ExecuteResult> {
  const userId = user.id;
  let row = await db.hermesProposal.findFirst({ where: { id, userId } });
  if (!row) return { ok: false, status: 404, message: "提案が見つかりません。" };

  if (row.status === "pending" && row.expiresAt <= now) {
    await sweepProposals(now);
    return { ok: false, status: 410, message: "期限（1時間）が過ぎたため実行できません。同じことをするなら頼み直してください。" };
  }

  const tool = proposalView(row)?.tool;
  const stored = readProposalArgs(row.args);
  if (!tool || !stored) return { ok: false, status: 409, message: "この提案は実行できません。" };
  const retrying = row.status === "unknown";
  if (row.status !== "pending" && !(retrying && RETRY_SAFE[tool])) {
    return { ok: false, status: 409, message: "この提案はすでに処理されています。" };
  }

  // 承認時にもう一度検証する（カードで直した値も、サーバーで検証し直す）
  const values = retrying ? stored.values : applyEdits(tool, stored.values, edits);
  const built = buildToolArgs(tool, values);
  if (!built.ok) return { ok: false, status: 400, message: built.reason };
  if (needsDeletePreview(tool) && !stored.preview) {
    return { ok: false, status: 409, message: "削除する対象を確認できていないため実行できません。頼み直してください。" };
  }

  if (tool === "link_mail" && !stored.linkTarget) {
    return { ok: false, status: 409, message: "紐づけ先を確認できていないため実行できません。頼み直してください。" };
  }

  if (isNoteTool(tool) && !stored.noteTarget) {
    return { ok: false, status: 409, message: "今のメモを確認できていないため実行できません。頼み直してください。" };
  }

  // アーカイブ（メールAPI）・紐づけと定期実行（MorrowのDB）はAIDEへ書かないので、ここでは接続を要らない
  const local = tool === "archive_mail" || tool === "link_mail" || tool === "create_schedule";
  if (tool === "create_schedule" && !isHermesProfileOwner(user)) return { ok: false, status: 403, message: "定期実行は持ち主のアカウントだけが登録できます。" };
  const server = local ? null : await connectedServerFor(userId, "aide");
  if (!local && !server) return { ok: false, status: 503, message: "AIDEが接続されていません。設定の接続から繋いでください。" };

  // pending → executing（unknown → executing）を1回だけ進めた側が実行する
  const claimed = await db.hermesProposal.updateMany({
    where: {
      id,
      userId,
      status: row.status,
      ...(row.status === "pending" ? { expiresAt: { gt: now } } : {}),
    },
    data: { status: "executing", args: toJson({ ...stored, values: built.args as ProposalArgs["values"] }) },
  });
  if (claimed.count !== 1) return { ok: false, status: 409, message: "この提案はすでに処理されています。" };

  let outcome: ToolOutcome | null = null;
  let reason: string | null = null;
  if (tool === "archive_mail") outcome = await archiveMails(user, mailIdsOf(built.args as ProposalArgs["values"]));
  if (tool === "link_mail") {
    try {
      outcome = await linkMail(user, built.args as ProposalArgs["values"]);
    } catch (error) {
      console.error("[aide-bot] メールを紐づけられなかった", error instanceof Error ? error.message : error);
    }
  }
  if (tool === "create_schedule") {
    try {
      outcome = await createScheduleFromProposal(userId, id, built.args as ProposalArgs["values"], now);
    } catch (error) {
      console.error("[aide-bot] 定期実行を登録できなかった", error instanceof Error ? error.message : error);
    }
  }
  if (isNoteTool(tool) && server && stored.noteTarget) {
    try {
      outcome = await replaceNote(server, tool, built.args, stored.noteTarget);
    } catch (error) {
      console.error(`[aide-bot] メモを置き換えられなかった（${tool}）`, error instanceof Error ? error.name : error);
      if (error instanceof McpCallError && error.reason !== null) outcome = { kind: "failed", code: "noteRejected", targetId: null, reason: error.reason };
    }
  }
  const attempts = RETRY_SAFE[tool] ? 2 : 1;
  for (let attempt = 0; attempt < attempts && outcome === null; attempt += 1) {
    // アーカイブ・紐づけ・定期実行・メモの置き換えは上で1回だけ実行した（結果が分からなければ利用者の「もう一度実行」に任せる）
    if (tool === "archive_mail" || tool === "link_mail" || tool === "create_schedule" || isNoteTool(tool) || !server) break;
    try {
      outcome = readHermesOutcome(tool, await callHermesWriteToolJson(server, tool, wireArgsFor(tool, built.args)));
    } catch (error) {
      console.error(`[aide-bot] Hermesの提案（${tool}）の実行に失敗した`, error instanceof Error ? error.message : error);
      if (error instanceof McpCallError && error.reason !== null) {
        // 道具が理由つきで断った＝実行されていない（確定した失敗）
        outcome = { kind: "failed", code: "error", targetId: null, reason: error.reason };
      }
      // それ以外（通信・タイムアウト・結果が読めない）は結果不明。同じ入力で再試行してよい道具だけもう一度呼ぶ
    }
  }
  if (outcome?.kind === "failed") reason = outcome.reason;

  if (outcome === null) {
    // 結果不明。引数は持ったまま、利用者に確かめさせる（または安全な道具だけ「もう一度実行」）
    await db.hermesProposal.updateMany({ where: { id, userId, status: "executing" }, data: { status: "unknown", outcome: "unknown" } });
  } else {
    await db.hermesProposal.updateMany({
      where: { id, userId, status: "executing" },
      data: {
        status: outcome.kind === "failed" ? "failed" : "done",
        outcome: outcome.code,
        targetId: outcome.targetId,
        args: Prisma.DbNull,
      },
    });
  }

  // メールのチャットから家計簿へ登録したら、確認待ちの「メールで対応する」から外す（#1422。`MailFlowRecord` は残らない経路）
  const mailId = (built.args as Record<string, unknown>).gmailMessageId;
  if (tool === "import_payment" && outcome !== null && outcome.kind !== "failed" && typeof mailId === "string" && isMailMessageId(mailId)) {
    await markMailHandled(userId, mailId);
  }

  row = await db.hermesProposal.findFirst({ where: { id, userId } });
  const view = row ? proposalView(row) : null;
  if (!view) return { ok: false, status: 500, message: "結果を読めませんでした。" };
  return { ok: true, view: { ...(await withMails(user, view)), reason } };
}

// ---- 取り下げ ----

export async function cancelProposal(userId: string, id: string): Promise<ExecuteResult> {
  const result = await db.hermesProposal.updateMany({
    where: { id, userId, status: { in: ["pending", "unknown"] } },
    data: { status: "cancelled", args: Prisma.DbNull },
  });
  const row = await db.hermesProposal.findFirst({ where: { id, userId } });
  if (!row) return { ok: false, status: 404, message: "提案が見つかりません。" };
  const view = proposalView(row);
  if (result.count !== 1) return { ok: false, status: 409, message: "この提案はすでに処理されています。", ...(view ? { view } : {}) };
  return view ? { ok: true, view } : { ok: false, status: 500, message: "結果を読めませんでした。" };
}

// ---- 期限切れ・結果不明・古い記録の掃除 ----

/**
 * 期限切れ（承認待ち1時間）・実行中のまま止まった行（→結果不明。引数は残す）・結果不明の長期放置（→期限切れ。引数を消す）を進め、
 * 90日を過ぎた記録を消す。画面の一覧と `/api/briefing` の `after()` から呼ぶ。
 */
export async function sweepProposals(now = new Date()): Promise<{ expired: number; stale: number; purged: number }> {
  const expired = await db.hermesProposal.updateMany({
    where: { status: "pending", expiresAt: { lte: now } },
    data: { status: "expired", args: Prisma.DbNull },
  });
  const stale = await db.hermesProposal.updateMany({
    where: { status: "executing", updatedAt: { lt: new Date(now.getTime() - STALE_EXECUTING_MS) } },
    data: { status: "unknown", outcome: "unknown" },
  });
  await db.hermesProposal.updateMany({
    where: { status: "unknown", updatedAt: { lt: new Date(now.getTime() - UNKNOWN_KEEP_MS) } },
    data: { status: "expired", outcome: "unknown_expired", args: Prisma.DbNull },
  });
  const cutoff = new Date(now.getTime() - RETENTION_DAYS * DAY_MS);
  const proposals = await db.hermesProposal.deleteMany({
    where: { createdAt: { lt: cutoff }, status: { in: ["done", "cancelled", "expired", "failed"] } },
  });
  const logs = await db.hermesActionLog.deleteMany({ where: { createdAt: { lt: cutoff } } });
  return { expired: expired.count, stale: stale.count, purged: proposals.count + logs.count };
}

// ---- Hermesへの伝言 ----

/** 次の発言の先頭に付ける、実行・取り下げの結果。送れたら `markNotesReported()` で伝達済みにする。 */
export async function pendingHermesNotes(userId: string, sessionIds: string[]): Promise<{ text: string; ids: string[] }> {
  const rows = await db.hermesProposal.findMany({
    where: { userId, sessionId: { in: sessionIds.map((id) => id.slice(0, 128)) }, reportedAt: null, status: { in: ["done", "cancelled", "failed", "expired"] } },
    orderBy: { createdAt: "asc" },
    take: 20,
  });
  return { text: hermesNote(rows), ids: rows.map((row) => row.id) };
}

export async function markNotesReported(userId: string, ids: string[], now = new Date()): Promise<void> {
  if (ids.length === 0) return;
  await db.hermesProposal.updateMany({ where: { userId, id: { in: ids }, reportedAt: null }, data: { reportedAt: now } });
}

// ---- 自動の書き込みの記録 ----

/**
 * Hermesが自動で行った書き込み（取り消せるもの）の記録。ストリームの `tool.complete` から**道具名と成否だけ**を残す
 * （引数・結果の本文は残さない）。失敗しても本筋は止めない。
 */
export async function recordAutoAction(input: { userId: string; sessionId: string; tool: string; ok: boolean }): Promise<void> {
  try {
    await db.hermesActionLog.create({
      data: { userId: input.userId, sessionId: input.sessionId.slice(0, 128), tool: input.tool.slice(0, 64), ok: input.ok },
    });
  } catch (error) {
    console.error("[aide-bot] Hermesの自動実行の記録に失敗した", error instanceof Error ? error.message : error);
  }
}
