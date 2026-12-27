/**
 * 秘書の処理中に送った発言の順番待ち（#1743。純粋）。画面（`ChatView`）が持ち、今のターンが終わったら次の発言として送る。
 * 実行中のターンには割り込まない。
 */

import { IMAGE_ONLY_TEXT, TURN_IMAGE_MAX_COUNT } from "./image-core.ts";

/** 1回の発言の上限（`POST /api/hermes/turns` の `MAX_TEXT`・入力欄の `maxLength` と同じ）。 */
export const QUEUE_TEXT_MAX = 4000;

/** ターンの開始は利用者ごとに3秒に1回（サーバーの `MIN_INTERVAL_MS`）。順番待ちを送る前にこれだけ空ける。 */
export const QUEUE_SEND_INTERVAL_MS = 3200;

export type QueuedMessage<Image = unknown, Mail extends { id: string } = { id: string }> = {
  id: number;
  /** 入力欄の文そのまま。画像だけの発言は空。 */
  text: string;
  images: Image[];
  /** その発言を送ったときの「Issueに貼る」（#1282）。画像が無ければ意味を持たない。 */
  issueImages: boolean;
  mail: Mail | null;
  /** 送信ボタンを押した時刻（#1846。タイマー・ストップウォッチの起点）。 */
  spokenAt: number;
};

let lastId = 0;

export function nextQueueId(): number {
  lastId += 1;
  return lastId;
}

export function mergedText(batch: readonly { text: string }[]): string {
  const text = batch
    .map((message) => message.text.trim())
    .filter((part) => part !== "")
    .join("\n");
  return text === "" ? IMAGE_ONLY_TEXT : text;
}

/**
 * 先頭から、1回の発言にまとめられる分を取り出す。次の場合は別の回に分ける:
 * 画像が上限を超える・まとめた文が上限を超える・添えるメールが違う・画像つきの発言どうしで「Issueに貼る」が違う
 * （オンの回は全画像が外部へ保存され、消せないため）。
 */
export function takeBatch<T extends QueuedMessage<unknown, { id: string }>>(queue: readonly T[]): { batch: T[]; rest: T[] } {
  let end = Math.min(1, queue.length);
  while (end < queue.length) {
    const candidate = queue.slice(0, end + 1);
    const withImages = candidate.filter((message) => message.images.length > 0);
    const imageCount = withImages.reduce((sum, message) => sum + message.images.length, 0);
    if (imageCount > TURN_IMAGE_MAX_COUNT) break;
    if (withImages.some((message) => message.issueImages !== withImages[0].issueImages)) break;
    if (candidate.some((message) => (message.mail?.id ?? null) !== (candidate[0].mail?.id ?? null))) break;
    if (mergedText(candidate).length > QUEUE_TEXT_MAX) break;
    end += 1;
  }
  return { batch: queue.slice(0, end), rest: queue.slice(end) };
}

/**
 * 順番待ちを自動で送ってよいか。**直前のターンが正常に完了した回だけ**——止めた・失敗した・通信が切れた回は、
 * 利用者が確かめて「送る」を押すまで残す。
 */
export function canAutoSend(state: {
  queued: number;
  held: boolean;
  busy: boolean;
  restoring: boolean;
  turnEnd: "complete" | "interrupted" | "error" | null | undefined;
}): boolean {
  return state.queued > 0 && !state.held && !state.busy && !state.restoring && state.turnEnd === "complete";
}
