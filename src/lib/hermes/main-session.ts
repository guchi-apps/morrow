import { db } from "@/lib/db";

import { createKeyedLock } from "./keyed-lock";
import { hermesClient } from "./client";
import { activeTurnOfSession } from "./turn-pump";
import { rollReason, ROLL_REQUESTED_CHARS, sessionState, type RollReason, type SessionState } from "./session-roll-core";
import { buildWorkNoteContext } from "./work-note-core";
import { getWorkNote, rollWorkNote } from "./work-note";

/**
 * 会話1本の裏のセッション（#1564）。**サーバー専用。** 利用者ごとに `kind=main` の現行セッションを1つ決め、
 * 区切る条件（`session-roll-core.ts`）を満たしたら作業メモ（`work-note.ts`）を更新して新しいセッションへ引き継ぐ。
 * どの端末から送っても同じ現行セッションへ送られる（端末のlocalStorageは使わない）。
 *
 * **区切っても、新しいセッションでターンが始まる（`promoteMainSession()`）までは今の現行を外さない**（#1572）。
 * 要約の後で中断・失敗した回は、次の送信が同じセッションから区切り直すので直近の発言が落ちない。
 * 本流の送信は `lockMainSession()` で利用者ごとに順番に通し、要約中の別の送信が会話を分けないようにする。
 */

/** 本流の送信を利用者ごとに1つずつ通す。区切りの判定からターンの開始の記録まで持ち続ける。 */
export const lockMainSession = createKeyedLock();

export interface MainResolution {
  /** 続けるセッション。新しく作るときはundefined。 */
  sessionId: string | undefined;
  /** 発言の先頭へ添える文（作業メモ・区切った直後は直近の発言）。 */
  context: string | null;
  /** 区切った理由（区切っていなければnull）。 */
  rolled: RollReason | null;
}

/** 現行の本流セッション（無ければnull）。 */
export async function currentMainSession(userId: string) {
  return db.hermesSession.findFirst({
    where: { userId, kind: "main" },
    orderBy: { createdAt: "desc" },
    select: { sessionId: true, createdAt: true, lastTurnAt: true, inputChars: true },
  });
}

/** 伝言を集める本流のセッションの数。提案の承認待ちは1時間で切れるので、直近の分で足りる。 */
const NOTE_SESSION_LIMIT = 20;

/**
 * 本流でターンを始めたことのあるセッション（区切り済みを含む。新しい順）。区切った後に確定した提案の結果を、
 * 次の発言で伝えるために使う（#1586）。従来の会話・定期実行は `lastTurnAt` が付かないので混ざらない。
 */
export async function mainSessionIds(userId: string): Promise<string[]> {
  const rows = await db.hermesSession.findMany({
    // 分けた会話（`sub`。#1749）の提案の結果は、その会話で伝える
    where: { userId, lastTurnAt: { not: null }, kind: { not: "sub" } },
    orderBy: { lastTurnAt: "desc" },
    take: NOTE_SESSION_LIMIT,
    select: { sessionId: true },
  });
  return rows.map((row) => row.sessionId);
}

/** 指示文の更新時刻（#1758）。読めない回（古いブリッジ・通信の失敗）はnullで、区切りの理由にしない。 */
async function instructionsUpdatedAt(): Promise<Date | null> {
  try {
    const { instructionsUpdatedAt: at } = await (await hermesClient()).profile();
    return at === null ? null : new Date(at);
  } catch {
    return null;
  }
}

/**
 * 送信の前に、`lockMainSession()` を持った状態で呼ぶ。区切る条件なら要約して新しいセッションを作る側へ、そうでなければ現行へ続ける。
 * 実行中・回答待ちのターンがあれば区切らない。
 */
export async function resolveMainSession(userId: string, now: Date = new Date()): Promise<MainResolution> {
  const current = await currentMainSession(userId);
  if (!current) return { sessionId: undefined, context: buildWorkNoteContext(await getWorkNote(userId), null), rolled: null };

  const busy = activeTurnOfSession(userId, current.sessionId) !== null;
  const reason = rollReason({ now, current, busy, instructionsUpdatedAt: busy ? null : await instructionsUpdatedAt() });
  if (!reason) return { sessionId: current.sessionId, context: buildWorkNoteContext(await getWorkNote(userId), null), rolled: null };

  const result = await rollWorkNote(userId, current.sessionId);
  // 要約できなかった回は、前の作業メモのまま、直近の発言を添えて続ける
  return {
    sessionId: undefined,
    context: buildWorkNoteContext(await getWorkNote(userId), result.recent),
    rolled: reason,
  };
}

export interface MainSessionStatus {
  state: SessionState;
  /** 現行セッションを始めた時刻（ISO）。無ければnull。 */
  since: string | null;
}

/** 現行の本流の状態（#1663）。 */
export async function mainSessionStatus(userId: string, now: Date = new Date()): Promise<MainSessionStatus> {
  const current = await currentMainSession(userId);
  const busy = current ? activeTurnOfSession(userId, current.sessionId) !== null : false;
  return { state: sessionState({ now, current, busy }), since: current?.createdAt.toISOString() ?? null };
}

/**
 * 次の送信で区切るように印を付ける（#1663）。要約と新しいセッションの作成は、次の送信の `resolveMainSession()` が行う。
 * 送信の準備中と重ならないよう `lockMainSession()` を持ち、実行中・回答待ちなら何もせず `busy` を返す。
 */
export async function requestMainRoll(userId: string, now: Date = new Date()): Promise<MainSessionStatus> {
  const release = await lockMainSession(userId);
  try {
    const status = await mainSessionStatus(userId, now);
    if (status.state !== "ready") return status;
    await db.hermesSession.updateMany({ where: { userId, kind: "main" }, data: { inputChars: ROLL_REQUESTED_CHARS } });
    return { ...status, state: "pending" };
  } finally {
    release();
  }
}

/** ターンを始めたセッションを本流の現行にする（他の現行は外す）。新しく作った回・初回に呼ぶ。 */
export async function promoteMainSession(userId: string, sessionId: string): Promise<void> {
  const id = sessionId.slice(0, 128);
  await db.hermesSession.updateMany({ where: { userId, kind: "main", sessionId: { not: id } }, data: { kind: "archive" } });
  await db.hermesSession.updateMany({ where: { userId, sessionId: id, scheduleId: null }, data: { kind: "main" } });
}

/** 現行の本流がHermesに無かった（#1614）。現行から外し、次の送信で新しいセッションを作らせる。 */
export async function demoteMainSession(userId: string, sessionId: string): Promise<void> {
  await db.hermesSession.updateMany({ where: { userId, kind: "main", sessionId: sessionId.slice(0, 128) }, data: { kind: "archive" } });
}

/** 送った入力の分だけ累計し、最後のターンの時刻を進める。 */
export async function recordMainTurn(userId: string, sessionId: string, inputChars: number, now: Date = new Date()): Promise<void> {
  await db.hermesSession.updateMany({
    where: { userId, sessionId: sessionId.slice(0, 128) },
    data: { lastTurnAt: now, inputChars: { increment: Math.max(0, Math.floor(inputChars)) } },
  });
}
