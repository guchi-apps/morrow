/**
 * 送信ごとの受付状況（#1763。純粋＋プロセス内の置き場）。
 *
 * 送信の直後に別アプリへ移るとブラウザの通信が切れ、指示がサーバーへ届いたのかが画面から分からない。画面が付けた
 * 送信idで受付状況を引けるようにして、届いた指示を入力欄へ戻さないようにする（画面側は `send-confirm.ts`）。
 *
 * プロセス内の記録（PM2で1プロセスという前提。`turn-pump.ts` と同じ）。指示の本文は持たない。
 */

/** 受付状況を持つ時間。別アプリから戻るまでを見込み、ターンの溜め（10分）より長く持つ。 */
export const RECEIPT_TTL_MS = 60 * 60 * 1000;

const SEND_ID_PATTERN = /^[A-Za-z0-9-]{8,64}$/;

export function isSendId(value: unknown): value is string {
  return typeof value === "string" && SEND_ID_PATTERN.test(value);
}

/**
 * - `preparing`: 届いて、ターンを始める前（前準備・順番待ち）
 * - `started`: ターンが始まった（`turnId` が取れなかった回は null）
 * - `not_sent`: 届いたが、ターンを始めずに終えた
 * - `stopped`: ターンを始めた直後に画面の切断を検知して止めた
 * - `unknown`: 記録が無い（届いていない・再起動・期限切れ）
 */
export type SendReceipt = { state: "preparing" | "not_sent" | "stopped" | "unknown" } | { state: "started"; turnId: string | null };

type Entry = { receipt: SendReceipt; expiresAt: number };

const globalStore = globalThis as { morrowSendReceipts?: Map<string, Entry> };
const receipts = (globalStore.morrowSendReceipts ??= new Map<string, Entry>());

const keyOf = (userId: string, sendId: string) => `${userId}:${sendId}`;

function put(userId: string, sendId: string, receipt: SendReceipt, now: number): void {
  receipts.set(keyOf(userId, sendId), { receipt, expiresAt: now + RECEIPT_TTL_MS });
}

export function beginReceipt(userId: string, sendId: string, now: number = Date.now()): void {
  for (const [key, entry] of receipts) if (entry.expiresAt <= now) receipts.delete(key);
  put(userId, sendId, { state: "preparing" }, now);
}

export function startReceipt(userId: string, sendId: string, turnId: string | null, now: number = Date.now()): void {
  put(userId, sendId, { state: "started", turnId }, now);
}

export function stopReceipt(userId: string, sendId: string, now: number = Date.now()): void {
  put(userId, sendId, { state: "stopped" }, now);
}

/** 要求の処理が終わった。ターンを始めていなければ「送っていない」にする。 */
export function settleReceipt(userId: string, sendId: string, now: number = Date.now()): void {
  if (readReceipt(userId, sendId, now).state === "preparing") put(userId, sendId, { state: "not_sent" }, now);
}

export function readReceipt(userId: string, sendId: string, now: number = Date.now()): SendReceipt {
  const entry = receipts.get(keyOf(userId, sendId));
  return entry && entry.expiresAt > now ? entry.receipt : { state: "unknown" };
}
