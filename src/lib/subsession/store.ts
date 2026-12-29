import { db } from "@/lib/db";
import { detectSensitive } from "@/lib/hermes/skill-core";

import { SUBSESSION_LIST_LIMIT, type SubsessionListItem } from "./core";

/**
 * 分けた会話（#1749）の行。**サーバー専用。** `HermesSession` の `kind=sub` で、持つのは題名と完了の時刻だけ。
 * 本流の画面・伝言（`timeline.ts` の `MAIN_WHERE`・`mainSessionIds()`）は `sub` を除く。
 */

export async function findSubsession(userId: string, sessionId: string) {
  return db.hermesSession.findFirst({
    where: { userId, sessionId: sessionId.slice(0, 128), kind: "sub" },
    select: { sessionId: true, title: true, doneAt: true },
  });
}

/** 左メニュー。完了していないものを、最後に話した順に。 */
export async function listSubsessions(userId: string, now: Date = new Date()): Promise<SubsessionListItem[]> {
  const rows = await db.hermesSession.findMany({
    where: { userId, kind: "sub", doneAt: null },
    orderBy: { lastTurnAt: "desc" },
    take: SUBSESSION_LIST_LIMIT,
    select: { sessionId: true, title: true },
  });
  if (rows.length === 0) return [];
  const pending = await db.hermesProposal.groupBy({
    by: ["sessionId"],
    where: { userId, status: "pending", expiresAt: { gt: now }, sessionId: { in: rows.map((row) => row.sessionId) } },
    _count: { _all: true },
  });
  const counts = new Map(pending.map((row) => [row.sessionId, row._count._all]));
  return rows.map((row) => ({ sessionId: row.sessionId, title: row.title ?? "分けた会話", pendingCount: counts.get(row.sessionId) ?? 0 }));
}

/** 分けた会話すべてのセッションid（本流の確認待ちから除くため）。 */
export async function subsessionIds(userId: string): Promise<string[]> {
  const rows = await db.hermesSession.findMany({ where: { userId, kind: "sub" }, select: { sessionId: true } });
  return rows.map((row) => row.sessionId);
}

/**
 * ターンを始めたら呼ぶ。新しい会話は題名を付けて `sub` にし、完了していたものは一覧へ戻す。
 * 題名は会話由来の文面なので、個人情報らしき文字列があれば残さない（#732の例外。`CLAUDE.md`）。
 */
export async function recordSubsessionTurn(userId: string, sessionId: string, title: string | null, now: Date = new Date()): Promise<void> {
  const stored = title && detectSensitive(title).length > 0 ? "分けた会話" : title;
  await db.hermesSession.updateMany({
    where: { userId, sessionId: sessionId.slice(0, 128) },
    data: { lastTurnAt: now, doneAt: null, ...(stored ? { kind: "sub", title: stored } : {}) },
  });
}

/** 話が進んで付け直した題名を保存する（#1783）。個人情報らしき文字列があれば今の題名のままにする。 */
export async function renameSubsession(userId: string, sessionId: string, title: string): Promise<void> {
  if (detectSensitive(title).length > 0) return;
  await db.hermesSession.updateMany({
    where: { userId, sessionId: sessionId.slice(0, 128), kind: "sub" },
    data: { title },
  });
}

export async function setSubsessionDone(userId: string, sessionId: string, done: boolean): Promise<boolean> {
  const result = await db.hermesSession.updateMany({
    where: { userId, sessionId: sessionId.slice(0, 128), kind: "sub" },
    data: { doneAt: done ? new Date() : null },
  });
  return result.count > 0;
}
