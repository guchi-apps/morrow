/**
 * チャットの「前回の会話」の記憶（#929。純粋寄り）。端末のlocalStorageにHermesのセッションidだけを、利用者idと組で持つ。
 * 会話の本文・idをMorrowのサーバーに残さないための置き場所。別の利用者のidは読まない。
 */

import { endTurn, type ChatState } from "./stream-view.ts";

export const SESSION_MEMORY_KEY = "morrow-chat-session";

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const SESSION_ID = /^[\w.:-]{1,128}$/;

export function loadSessionId(storage: StorageLike | null, userId: string): string | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(SESSION_MEMORY_KEY);
    if (!raw) return null;
    const value = JSON.parse(raw) as { userId?: unknown; sessionId?: unknown } | null;
    if (!value || value.userId !== userId || typeof value.sessionId !== "string") return null;
    return SESSION_ID.test(value.sessionId) && !/^\.+$/.test(value.sessionId) ? value.sessionId : null;
  } catch {
    return null;
  }
}

export function saveSessionId(storage: StorageLike | null, userId: string, sessionId: string): void {
  try {
    storage?.setItem(SESSION_MEMORY_KEY, JSON.stringify({ userId, sessionId }));
  } catch {
    // 保存できない環境（プライベートウィンドウなど）では、その場の会話だけで続ける
  }
}

export function clearSessionId(storage: StorageLike | null): void {
  try {
    storage?.removeItem(SESSION_MEMORY_KEY);
  } catch {
    // 消せなくても次の読み出しで利用者idが違えば無視される
  }
}

export function browserStorage(): StorageLike | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

/**
 * 画面遷移で戻ったときの会話のメモリ上の控え（#976）。JSのモジュール変数にだけ持つので、保存はされず、ページの再読み込みで消える。
 * 画面（`ChatView`）は別の画面へ移ると捨てられるため、戻るたびにHermesの履歴を取り直すと、通信の揺れで取れなかった回に会話が消える。
 * 利用者idが違えば読まない。
 */
let chatSnapshot: { userId: string; state: ChatState } | null = null;

/** 続きを受け直せないとき、実行は画面を離れた時点で終わっている。実行中の印と、答えを待つ承認（もう答えられない）を落として持つ。 */
export function saveChatSnapshot(userId: string, state: ChatState, resumable = false): void {
  if (state.items.length === 0 || !state.sessionId) return;
  // 実行中のターンを続きから受け直せるとき（#1000）は、実行中・承認待ちを落とさずそのまま持つ
  if (resumable) {
    chatSnapshot = { userId, state };
    return;
  }
  const settled = endTurn(state);
  chatSnapshot = {
    userId,
    state: { ...settled, items: settled.items.filter((item) => !(item.kind === "approval" && item.status === "waiting")) },
  };
}

export function loadChatSnapshot(userId: string): ChatState | null {
  return chatSnapshot && chatSnapshot.userId === userId ? chatSnapshot.state : null;
}

export function clearChatSnapshot(): void {
  chatSnapshot = null;
}

/**
 * 画面を離れたときに実行中だったターン（#1000）。サーバーは画面の接続と無関係に続きを溜めているので、戻ったら
 * `received`（受けたイベント数）の続きから受け直す。`ChatState` の控えと同じくメモリにだけ持つ。
 */
let activeTurn: { userId: string; turnId: string; received: number } | null = null;

export function saveActiveTurn(userId: string, turnId: string, received: number): void {
  activeTurn = { userId, turnId, received };
}

/** 控えの会話が続きを受け直せるターンを持っているか（読むだけ。消すのは `clearActiveTurn()`）。 */
export function peekActiveTurn(userId: string, state: ChatState): { turnId: string; received: number } | null {
  if (!activeTurn || activeTurn.userId !== userId || state.turnId !== activeTurn.turnId) return null;
  return { turnId: activeTurn.turnId, received: activeTurn.received };
}

export function clearActiveTurn(): void {
  activeTurn = null;
}

/**
 * 送信の準備中（ターンidを受ける前）に画面を離れた指示の文（#1376）。離れると送信は中断され、サーバーは始める前なら
 * ターンを始めない（#1356）。戻った画面が入力欄へ戻せるよう、他の控えと同じくメモリにだけ持つ（保存はしない）。
 */
let unsentText: { userId: string; text: string } | null = null;

export function saveUnsentText(userId: string, text: string): void {
  unsentText = text.trim() === "" ? null : { userId, text };
}

/** 控えた文を取り出して消す。利用者idが違えば読まずに捨てる。 */
export function takeUnsentText(userId: string): string | null {
  const saved = unsentText;
  unsentText = null;
  return saved && saved.userId === userId ? saved.text : null;
}
