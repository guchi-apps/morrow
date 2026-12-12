import { db } from "@/lib/db";
import { hermesClient } from "@/lib/hermes/client";
import { HermesError } from "@/lib/hermes/client-core";
import { HISTORY_MAX_LIMIT, type HistoryMessage } from "@/lib/hermes/contract";

import { pickThreadExchanges, THREAD_PAGE_SIZE } from "./core";

/** テーマの一覧と中身（#1626）。**サーバー専用。** 本文はHermesの履歴をそのつど引き、保存しない。 */

export type ThreadSummary = { id: string; title: string; lastAt: number; count: number };

export async function listThreads(userId: string): Promise<ThreadSummary[]> {
  const rows = await db.chatThread.findMany({
    where: { userId },
    orderBy: { lastAt: "desc" },
    take: 200,
    select: { id: true, title: true, lastAt: true, _count: { select: { marks: true } } },
  });
  return rows.map((row) => ({ id: row.id, title: row.title, lastAt: row.lastAt.getTime(), count: row._count.marks }));
}

export async function threadOf(userId: string, id: string) {
  return db.chatThread.findFirst({ where: { id, userId }, select: { id: true, title: true } });
}

export type ThreadMessage = HistoryMessage & { sessionId: string };

export type ThreadPage = {
  /** 古い順。 */
  messages: ThreadMessage[];
  /** これより前を読むときの `before`（無ければ null）。 */
  before: number | null;
  /** 印はあるのに読めなかった発言の数（古いブリッジ・Hermesに無い会話）。 */
  missing: number;
};

/** 1つの会話から、`oldest` の発言まで遡って読む。Hermesに無ければ空。 */
async function readSince(sessionId: string, oldest: number): Promise<HistoryMessage[]> {
  const client = await hermesClient();
  let messages: HistoryMessage[] = [];
  let before: number | undefined;
  for (let page = 0; page < 3; page += 1) {
    let history;
    try {
      history = await client.history(sessionId, { limit: HISTORY_MAX_LIMIT, before });
    } catch (error) {
      if (error instanceof HermesError && error.kind === "no_session") return messages;
      throw error;
    }
    // 古いブリッジは `before` を無視して直近を返すので、進まなければ打ち切る
    const fresh = before === undefined ? history.messages : history.messages.filter((m) => m.at !== null && m.at < (before as number));
    messages = [...fresh, ...messages];
    const first = fresh.find((m) => m.at !== null)?.at ?? null;
    if (!history.hasMore || first === null || first <= oldest) break;
    before = first;
  }
  return messages;
}

export async function loadThreadPage(userId: string, threadId: string, before: number | null): Promise<ThreadPage> {
  const rows = await db.chatTurnMark.findMany({
    where: { userId, threadId, ...(before !== null ? { at: { lt: new Date(before) } } : {}) },
    orderBy: { at: "desc" },
    take: THREAD_PAGE_SIZE + 1,
    select: { sessionId: true, at: true },
  });
  const marks = rows.slice(0, THREAD_PAGE_SIZE);
  const bySession = new Map<string, number[]>();
  for (const mark of marks) bySession.set(mark.sessionId, [...(bySession.get(mark.sessionId) ?? []), mark.at.getTime()]);

  const blocks = await Promise.all(
    [...bySession].map(async ([sessionId, ats]) => {
      const messages = pickThreadExchanges(await readSince(sessionId, Math.min(...ats)), new Set(ats));
      return messages.map((m): ThreadMessage => ({ ...m, sessionId }));
    }),
  );
  // 会話ごとのまとまりを、始まりの古い順に並べる（中の順は履歴のまま）
  const messages = blocks
    .filter((block) => block.length > 0)
    .sort((a, b) => (a[0].at ?? 0) - (b[0].at ?? 0))
    .flat();
  const found = messages.filter((m) => m.role === "user").length;
  return {
    messages,
    before: rows.length > THREAD_PAGE_SIZE ? marks[marks.length - 1].at.getTime() : null,
    missing: Math.max(0, marks.length - found),
  };
}
