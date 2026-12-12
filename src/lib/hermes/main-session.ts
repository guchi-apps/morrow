import { db } from "@/lib/db";

import { activeTurnOfSession } from "./turn-pump";
import { rollReason, type RollReason } from "./session-roll-core";
import { buildWorkNoteContext } from "./work-note-core";
import { getWorkNote, rollWorkNote } from "./work-note";

/**
 * 会話1本の裏のセッション（#1564）。**サーバー専用。** 利用者ごとに `kind=main` の現行セッションを1つ決め、
 * 区切る条件（`session-roll-core.ts`）を満たしたら作業メモ（`work-note.ts`）を更新して新しいセッションへ引き継ぐ。
 * どの端末から送っても同じ現行セッションへ送られる（端末のlocalStorageは使わない）。
 */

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

/**
 * 送信の前に呼ぶ。区切る条件なら要約して現行を外し（新しいセッションを作る側へ）、そうでなければ現行へ続ける。
 * 実行中・回答待ちのターンがあれば区切らない。同時に区切る端末は、現行を外す更新（条件付き）に勝った側だけが要約する。
 */
export async function resolveMainSession(userId: string, now: Date = new Date()): Promise<MainResolution> {
  const note = await getWorkNote(userId);
  const current = await currentMainSession(userId);
  if (!current) return { sessionId: undefined, context: buildWorkNoteContext(note, null), rolled: null };

  const busy = activeTurnOfSession(userId, current.sessionId) !== null;
  const reason = rollReason({ now, current, busy });
  if (!reason) return { sessionId: current.sessionId, context: buildWorkNoteContext(note, null), rolled: null };

  // 条件付きで現行を外す。負けた側（別端末が先に区切った）は、勝った側が作る新しい現行へ送る
  const won = (await db.hermesSession.updateMany({ where: { sessionId: current.sessionId, userId, kind: "main" }, data: { kind: "archive" } })).count === 1;
  if (!won) {
    const next = await currentMainSession(userId);
    return { sessionId: next?.sessionId, context: buildWorkNoteContext(await getWorkNote(userId), null), rolled: null };
  }
  const result = await rollWorkNote(userId, current.sessionId);
  // 要約できなかった回は、前の作業メモのまま、直近の発言を添えて続ける
  return { sessionId: undefined, context: buildWorkNoteContext(await getWorkNote(userId), result.recent), rolled: reason };
}

/** ターンを始めたセッションを本流の現行にする（他の現行は外す）。新しく作った回・初回に呼ぶ。 */
export async function promoteMainSession(userId: string, sessionId: string): Promise<void> {
  const id = sessionId.slice(0, 128);
  await db.hermesSession.updateMany({ where: { userId, kind: "main", sessionId: { not: id } }, data: { kind: "archive" } });
  await db.hermesSession.updateMany({ where: { userId, sessionId: id, scheduleId: null }, data: { kind: "main" } });
}

/** 送った入力の分だけ累計し、最後のターンの時刻を進める。 */
export async function recordMainTurn(userId: string, sessionId: string, inputChars: number, now: Date = new Date()): Promise<void> {
  await db.hermesSession.updateMany({
    where: { userId, sessionId: sessionId.slice(0, 128) },
    data: { lastTurnAt: now, inputChars: { increment: Math.max(0, Math.floor(inputChars)) } },
  });
}
