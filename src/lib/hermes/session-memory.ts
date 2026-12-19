/**
 * チャット画面の、画面遷移をまたぐ控え（#976・#1000・#1376。純粋寄り）。**メモリにだけ持ち、保存しない**
 * （ページの再読み込みで消える）。会話は1本（#1614）で、どのセッションを続けるかはサーバーが決めるので、
 * 端末にセッションidは覚えない。
 */

import { endTurn, type ChatState } from "./stream-view.ts";

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/**
 * 順番待ちの発言（#1743）。画面を移っても残し、戻った画面が送る。他の控えと同じくメモリにだけ持つ。
 * `held` は自動では送らない印（止めた・失敗した・送信中に離れた）。
 */
let sendQueue: { userId: string; items: unknown[]; held: boolean } | null = null;

export function saveSendQueue(userId: string, items: readonly unknown[], held: boolean): void {
  sendQueue = items.length === 0 ? null : { userId, items: [...items], held };
}

/** 読むだけ（消すのは空の順番待ちを保存したとき）。利用者idが違えば読まない。 */
export function loadSendQueue<T>(userId: string): { items: T[]; held: boolean } {
  return sendQueue && sendQueue.userId === userId ? { items: sendQueue.items as T[], held: sendQueue.held } : { items: [], held: false };
}

/** 端末の保存領域（声かけの日付などに使う）。使えない環境はnull。 */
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
  // 過去の発言を読み終えていない状態（`older` が未定）は控えない。戻った画面が読み直せるように、古い控えも残さない
  if (state.items.length === 0 || !state.sessionId || state.older === undefined) {
    chatSnapshot = null;
    return;
  }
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
