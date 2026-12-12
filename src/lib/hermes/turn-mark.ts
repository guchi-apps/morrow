import { assignThread } from "@/lib/chat-thread/assign";
import { findSentMessage } from "@/lib/chat-thread/core";
import { threadsEnabled } from "@/lib/chat-thread/jev";
import { db } from "@/lib/db";
import { isMailMessageId } from "@/lib/mail/contract";

import { hermesClient } from "./client";

/**
 * 本流の発言に印を付ける（#1614。`ChatTurnMark`）。**サーバー専用。**
 * 発言の時刻はHermesが持つ（Morrowの時計とは一致しない）ので、ターンの後に履歴を読み、送った文と一致する
 * 最後の利用者の発言の時刻を鍵にする。本文は保存しない。
 */

/** メールを添えた発言の後、続きの発言で作った予定・タスクも同じメールへ紐づける時間。 */
const MAIL_CARRY_MS = 10 * 60 * 1000;

/** 印を付ける発言を探すときに読む件数（道具を使った返答は1回で複数の行になる）。 */
const HISTORY_LIMIT = 30;

/**
 * 本流の発言に、添えたメール（#1614）とテーマ（#1626）を結ぶ。テーマの判定は時間がかかるので待たない。
 */
export async function recordTurnMark(userId: string, sessionId: string, userText: string, mailId: string | null): Promise<void> {
  if (!mailId && !threadsEnabled()) return;
  try {
    const history = await (await hermesClient()).history(sessionId, { limit: HISTORY_LIMIT });
    const sent = findSentMessage(history.messages, userText);
    if (!sent) return;
    const at = new Date(sent.at);
    if (mailId) {
      const key = { userId, sessionId: sessionId.slice(0, 128), at };
      await db.chatTurnMark.upsert({
        where: { userId_sessionId_at: key },
        create: { ...key, mailMessageId: mailId },
        update: { mailMessageId: mailId },
      });
    }
    if (threadsEnabled()) void assignThread(userId, { sessionId, at, text: userText, previousText: sent.previousText });
  } catch (error) {
    console.error("[aide-bot] 発言の印を記録できなかった", error instanceof Error ? error.message : error);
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
