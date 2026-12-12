import { db } from "@/lib/db";
import { isMailMessageId } from "@/lib/mail/contract";

import { hermesClient } from "./client";
import { typedMessages } from "./prompt-attachment";

/**
 * 本流の発言に印を付ける（#1614。`ChatTurnMark`）。**サーバー専用。**
 * 発言の時刻はHermesが持つ（Morrowの時計とは一致しない）ので、ターンの後に履歴を読み、送った文と一致する
 * 最後の利用者の発言の時刻を鍵にする。本文は保存しない。
 */

/** メールを添えた発言の後、続きの発言で作った予定・タスクも同じメールへ紐づける時間。 */
const MAIL_CARRY_MS = 10 * 60 * 1000;

export async function recordMailTurnMark(userId: string, sessionId: string, userText: string, mailId: string): Promise<void> {
  try {
    const history = await (await hermesClient()).history(sessionId, { limit: 10 });
    const sent = userText.trim();
    const message = history.messages.findLast((m) => m.role === "user" && typedMessages([m])[0]?.text.trim() === sent);
    if (!message || message.at === null) return;
    const key = { userId, sessionId: sessionId.slice(0, 128), at: new Date(message.at) };
    await db.chatTurnMark.upsert({
      where: { userId_sessionId_at: key },
      create: { ...key, mailMessageId: mailId },
      update: { mailMessageId: mailId },
    });
  } catch (error) {
    console.error("[aide-bot] 発言とメールの結び付けを記録できなかった", error instanceof Error ? error.message : error);
  }
}

/** 直前（10分以内）にこの会話でメールを添えていれば、そのメール。予定・タスクの紐づけだけに使う。 */
export async function recentMailOfSession(userId: string, sessionId: string, now: Date = new Date()): Promise<string | null> {
  const row = await db.chatTurnMark
    .findFirst({
      where: { userId, sessionId: sessionId.slice(0, 128), mailMessageId: { not: null }, createdAt: { gte: new Date(now.getTime() - MAIL_CARRY_MS) } },
      orderBy: { createdAt: "desc" },
      select: { mailMessageId: true },
    })
    .catch(() => null);
  return row && isMailMessageId(row.mailMessageId) ? row.mailMessageId : null;
}
