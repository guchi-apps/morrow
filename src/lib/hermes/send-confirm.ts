/**
 * 応答を受ける前に通信が切れた送信が、サーバーへ届いたかを確かめる（#1763。画面側・純寄り）。
 * 自動で送り直しはしない（二重実行になりうる）。
 */

import type { SendReceipt } from "./send-receipt.ts";

export type Delivery =
  | { state: "delivered"; turnId: string | null }
  /** サーバーが受け取って、ターンを始めなかった。 */
  | { state: "not_sent" }
  /** サーバーが始めた直後に、切断を検知して止めた。 */
  | { state: "stopped" }
  /** 記録が無い・確かめられない。届いていた可能性を否定できない。 */
  | { state: "unconfirmed" };

const DELAYS = [500, 1000, 2000, 3000];
const MAX_FAILURES = 6;
const MAX_UNKNOWN = 3;
/** 準備中（順番待ちを含む）を待つ回数。3秒間隔で約3分。 */
const MAX_PREPARING = 60;

/** 送信id。`randomUUID()` はHTTPSでないと使えないので使わない。 */
export function newSendId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function fetchReceipt(sendId: string, signal: AbortSignal): Promise<SendReceipt | null> {
  try {
    const response = await fetch(`/api/hermes/receipts/${encodeURIComponent(sendId)}`, { cache: "no-store", signal });
    if (!response.ok) return null;
    const data = (await response.json()) as SendReceipt;
    return typeof data?.state === "string" ? data : null;
  } catch {
    return null;
  }
}

export async function confirmDelivery(options: {
  signal: AbortSignal;
  /** 画面が表に出ていて回線もあるまで待つ。 */
  ready: (signal: AbortSignal) => Promise<void>;
  sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  read: (signal: AbortSignal) => Promise<SendReceipt | null>;
}): Promise<Delivery> {
  const { signal, ready, sleep, read } = options;
  let failures = 0;
  let unknown = 0;
  let preparing = 0;
  for (let attempt = 0; ; attempt += 1) {
    await ready(signal);
    if (signal.aborted) break;
    const receipt = await read(signal);
    if (signal.aborted) break;
    if (receipt?.state === "started") return { state: "delivered", turnId: receipt.turnId };
    if (receipt?.state === "not_sent" || receipt?.state === "stopped") return { state: receipt.state };
    if (receipt === null) failures += 1;
    else if (receipt.state === "unknown") unknown += 1;
    else preparing += 1;
    if (failures >= MAX_FAILURES || unknown >= MAX_UNKNOWN || preparing >= MAX_PREPARING) break;
    await sleep(DELAYS[Math.min(attempt, DELAYS.length - 1)], signal);
  }
  return { state: "unconfirmed" };
}
