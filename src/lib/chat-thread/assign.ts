import { modelFor } from "@/lib/chat-model-server";
import { db } from "@/lib/db";
import { createKeyedLock } from "@/lib/hermes/keyed-lock";
import { runLlmRecorded } from "@/lib/llm/run";

import {
  buildChoiceRequest,
  buildTitlePrompt,
  decideThread,
  parseTitleReply,
  shareableText,
  THREAD_CANDIDATES,
  THREAD_KEEP_DAYS,
  type ThreadCandidate,
} from "./core";
import { askThreadChoice } from "./jev";

/**
 * 発言にテーマを付ける（#1626）。**サーバー専用。** 持つのはテーマ名（20字まで）と印だけで、発言の本文は保存しない。
 * テーマ名は会話由来の文面をDBに持つ例外（#732）。削除の契機は利用者の削除・テーマの削除・365日動きが無い。
 */

const TITLE_TIMEOUT_MS = 90_000;
/** 利用者ごとに1つずつ決める（続けて送った発言が、同じ話を2つのテーマにしないように）。 */
const lock = createKeyedLock();

async function createThread(userId: string, text: string, at: Date): Promise<string | null> {
  try {
    const result = await runLlmRecorded({
      userId,
      feature: "hermes_thread",
      label: "会話のテーマの名前",
      model: await modelFor(userId, "mail"),
      prompt: buildTitlePrompt(text),
      timeoutMs: TITLE_TIMEOUT_MS,
    });
    const title = parseTitleReply(result.messages.at(-1) ?? result.text);
    if (!title) return null;
    return (await db.chatThread.create({ data: { userId, title, lastAt: at }, select: { id: true } })).id;
  } catch (error) {
    console.error("[aide-bot] テーマの名前を作れなかった", error instanceof Error ? error.message : error);
    return null;
  }
}

async function decide(userId: string, at: Date, text: string, previousText: string | null): Promise<string | null> {
  const last = await db.chatTurnMark.findFirst({
    where: { userId, threadId: { not: null }, at: { lt: at } },
    orderBy: { at: "desc" },
    select: { thread: { select: { id: true, title: true } } },
  });
  const current: ThreadCandidate | null = last?.thread ?? null;
  const shared = shareableText(text);
  // 送れない発言は、判定せず直前の続き
  if (shared === null) return current?.id ?? null;
  const others = await db.chatThread.findMany({
    where: { userId, ...(current ? { id: { not: current.id } } : {}) },
    orderBy: { lastAt: "desc" },
    take: THREAD_CANDIDATES,
    select: { id: true, title: true },
  });
  if (!current && others.length === 0) return createThread(userId, shared, at);
  const request = buildChoiceRequest({ current, others, previousText: previousText ? shareableText(previousText) : null, text: shared });
  const answer = await askThreadChoice(userId, request);
  // 判定に失敗した回は、直前の続き（新しいテーマを増やさない）
  if (answer === null) return current?.id ?? null;
  const decision = decideThread(answer, current, others);
  if (decision.kind === "existing") return decision.id;
  if (decision.kind === "new") return (await createThread(userId, shared, at)) ?? current?.id ?? null;
  return current?.id ?? null;
}

/** 失敗しても会話には影響させない（ログのみ）。 */
export async function assignThread(
  userId: string,
  message: { sessionId: string; at: Date; text: string; previousText: string | null },
): Promise<void> {
  const release = await lock(userId);
  try {
    const threadId = await decide(userId, message.at, message.text, message.previousText);
    if (!threadId) return;
    const key = { userId, sessionId: message.sessionId.slice(0, 128), at: message.at };
    await db.chatTurnMark.upsert({ where: { userId_sessionId_at: key }, create: { ...key, threadId }, update: { threadId } });
    await db.chatThread.updateMany({ where: { id: threadId, userId, lastAt: { lt: message.at } }, data: { lastAt: message.at } });
  } catch (error) {
    console.error("[aide-bot] 発言のテーマを記録できなかった", error instanceof Error ? error.message : error);
  } finally {
    release();
  }
}

/** テーマを消す（印のテーマが外れるだけで、会話は残る）。消せたら true。 */
export async function deleteThread(userId: string, id: string): Promise<boolean> {
  const { count } = await db.chatThread.deleteMany({ where: { id, userId } });
  if (count > 0) await db.chatTurnMark.deleteMany({ where: { userId, threadId: null, mailMessageId: null } });
  return count > 0;
}

/** 365日動きの無いテーマと、何も指さなくなった印を消す（`/api/mail/cron` の末尾から）。 */
export async function pruneThreads(now: Date = new Date()): Promise<void> {
  await db.chatThread.deleteMany({ where: { lastAt: { lt: new Date(now.getTime() - THREAD_KEEP_DAYS * 24 * 60 * 60 * 1000) } } });
  await db.chatTurnMark.deleteMany({ where: { threadId: null, mailMessageId: null } });
}
