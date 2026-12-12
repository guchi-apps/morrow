import { db } from "@/lib/db";
import { buildMailContext, mailContextLabel } from "@/lib/hermes/mail-context-core";
import { getMailCached, type MailUser } from "@/lib/mail/aide-client";
import { isMailMessageId, MAIL_FAILURE_MESSAGES } from "@/lib/mail/contract";
import { addMailLink, linksForMessage } from "@/lib/mail/link";
import type { LinkTarget } from "@/lib/mail/link-core";
import { plainBody } from "@/lib/mail/suggest-core";

/**
 * メール本文の画面から始めたHermesの会話（#1284）。**サーバー専用**（Prisma・AIDEのメールAPIを引く）。
 *
 * - 会話とメールの結びつきは `HermesSession.mailMessageId` だけに持つ（件名・本文はMorrowのDBに残さない。#732）
 * - 添える本文は `getMailCached()`（直前に画面で開いた10分以内の本文があれば使う。#1356。返すたびに持ち主を照合する）。本文はHermesのセッションに道具の結果と同じく残る（#1151と同じ扱い）
 */

export type MailContextResult =
  | { ok: true; prompt: string; label: string }
  | { ok: false; message: string };

/** 会話の最初の発言に添えるメールの文脈。持ち主でない・取れないときは理由（会話を始めない）。 */
export async function mailContextFor(user: MailUser, mailId: string): Promise<MailContextResult> {
  const result = await getMailCached(user, mailId);
  if (!result.ok) {
    return { ok: false, message: `メールを読み込めなかったため、会話を始めませんでした。${result.message ?? MAIL_FAILURE_MESSAGES[result.kind]}` };
  }
  const message = result.value.message;
  const links = await linksForMessage(user.id, mailId);
  const prompt = buildMailContext(
    { id: mailId, subject: message.subject, from: message.from, receivedAt: message.receivedAt, body: plainBody(message.text, message.html) },
    links.map((link) => ({ kind: link.kind, title: link.title, dateText: link.dateText, targetId: link.targetId })),
  );
  return { ok: true, prompt, label: mailContextLabel(message.subject) };
}

/** 始まった会話をメールへ結ぶ（自分のセッションだけ）。失敗しても会話は止めない。 */
export async function linkSessionToMail(userId: string, sessionId: string, mailId: string): Promise<void> {
  try {
    await db.hermesSession.updateMany({ where: { sessionId: sessionId.slice(0, 128), userId }, data: { mailMessageId: mailId } });
  } catch (error) {
    console.error("[aide-bot] Hermesの会話をメールへ結べなかった", error instanceof Error ? error.message : error);
  }
}

/** その会話が結ばれているメールのID（自分のセッションだけ）。無ければnull。 */
export async function mailOfSession(userId: string, sessionId: string): Promise<string | null> {
  try {
    const row = await db.hermesSession.findUnique({ where: { sessionId: sessionId.slice(0, 128) }, select: { userId: true, mailMessageId: true } });
    return row && row.userId === userId && isMailMessageId(row.mailMessageId) ? row.mailMessageId : null;
  } catch {
    return null;
  }
}

/** 会話を結んだメールのID（自分のセッションのうち、メールに結ばれたもの）。一覧の「📧 メール」の印に使う。 */
export async function mailIdsOfSessions(userId: string, sessionIds: string[]): Promise<Map<string, string>> {
  if (sessionIds.length === 0) return new Map();
  const rows = await db.hermesSession.findMany({
    where: { userId, sessionId: { in: sessionIds }, mailMessageId: { not: null } },
    select: { sessionId: true, mailMessageId: true },
  });
  return new Map(rows.filter((row) => isMailMessageId(row.mailMessageId)).map((row) => [row.sessionId, row.mailMessageId as string]));
}

/** そのメールの話をした会話のid（作成が新しい順・最大20件）。従来の会話に加え、本流でメールを添えた発言のある分（#1614）。 */
export async function sessionsOfMail(userId: string, mailId: string): Promise<string[]> {
  const marks = await db.chatTurnMark.findMany({
    where: { userId, mailMessageId: mailId },
    orderBy: { at: "desc" },
    take: 40,
    select: { sessionId: true },
  });
  const rows = await db.hermesSession.findMany({
    where: { userId, OR: [{ mailMessageId: mailId }, { sessionId: { in: marks.map((mark) => mark.sessionId) } }] },
    orderBy: { createdAt: "desc" },
    take: 20,
    select: { sessionId: true },
  });
  return rows.map((row) => row.sessionId);
}

/** 会話で作った予定・タスクをメールへ紐づける（由来 `chat`）。 */
export async function linkCreatedToMail(user: MailUser, mailId: string, target: LinkTarget): Promise<void> {
  await addMailLink(user, mailId, target, "chat");
}

export type MailHeader = { id: string; subject: string | null; from: string | null };

/** チャット画面の帯に出す件名（画面表示用の本文キャッシュを使う。持ち主の照合込み）。取れなければ件名なし（メールへのリンクは出す）。 */
export async function mailHeaderFor(user: MailUser, mailId: string): Promise<MailHeader> {
  const result = await getMailCached(user, mailId);
  if (!result.ok) return { id: mailId, subject: null, from: null };
  return { id: mailId, subject: result.value.message.subject, from: result.value.message.from };
}
