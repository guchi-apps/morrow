/**
 * 「止める」「新しい会話」で送ったinterruptが届かなかったとき（回線の一時断など）に、旧ターンが続かないよう
 * ターンIDを控えて再送する（#1005）。サーバーは画面の接続が切れてもターンを続けるので、interruptが届くまでは止まらない。
 *
 * - 控えは `sessionStorage`（同じタブの再読み込み・画面遷移を越える）。使えなければメモリだけ
 * - 「止まった」とみなすのは、interruptが成功したとき、またはサーバーがそのターンを知らないとき（404。終了・期限切れ・再起動）
 * - 持ち主の照合はサーバー（`interrupt` ルート）が行う。ここはidを控えるだけ
 */

const KEY = "morrow-hermes-pending-interrupts";
const MAX_PENDING = 20;
const ID_PATTERN = /^[A-Za-z0-9_.:-]{1,200}$/;

export type InterruptStorage = Pick<Storage, "getItem" | "setItem">;
export type InterruptOutcome = "done" | "retry";

const memory = new Set<string>();

function read(storage: InterruptStorage | null): string[] {
  const ids = new Set(memory);
  try {
    const raw = storage?.getItem(KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    if (Array.isArray(parsed)) for (const id of parsed) if (typeof id === "string" && ID_PATTERN.test(id)) ids.add(id);
  } catch {
    // 読めなければメモリだけ
  }
  return [...ids].slice(-MAX_PENDING);
}

function write(storage: InterruptStorage | null, ids: string[]): void {
  memory.clear();
  for (const id of ids) memory.add(id);
  try {
    storage?.setItem(KEY, JSON.stringify(ids));
  } catch {
    // 書けなければメモリだけ
  }
}

export function addPendingInterrupt(storage: InterruptStorage | null, turnId: string): void {
  if (!ID_PATTERN.test(turnId)) return;
  const ids = read(storage).filter((id) => id !== turnId);
  write(storage, [...ids, turnId].slice(-MAX_PENDING));
}

export function removePendingInterrupt(storage: InterruptStorage | null, turnId: string): void {
  write(
    storage,
    read(storage).filter((id) => id !== turnId),
  );
}

export function listPendingInterrupts(storage: InterruptStorage | null): string[] {
  return read(storage);
}

/** interruptの応答から、控えを消してよいかを決める。成功と「そのターンは無い（404）」は消す。それ以外は再送する。 */
export function interruptOutcome(status: number | null): InterruptOutcome {
  return status !== null && ((status >= 200 && status < 300) || status === 404) ? "done" : "retry";
}

/** 控えている全ターンへinterruptを送り、止まったものを控えから消す。残りがあるかを返す。 */
export async function flushInterrupts(storage: InterruptStorage | null, send: (turnId: string) => Promise<number | null>): Promise<boolean> {
  for (const turnId of listPendingInterrupts(storage)) {
    let status: number | null = null;
    try {
      status = await send(turnId);
    } catch {
      status = null;
    }
    if (interruptOutcome(status) === "done") removePendingInterrupt(storage, turnId);
  }
  return listPendingInterrupts(storage).length > 0;
}

/**
 * 「止める」の送信で、画面自身の受信（ターンのSSE）を手放すまでの待ち（ミリ秒）。#1357
 *
 * 本番はHTTP/1.1で、ブラウザは同じ相手への同時接続を6本までしか張らない。受信の接続が上限を埋めていると、interruptは
 * 送られないまま待たされ、時間切れで「届いていません」になる（実機で、Hermes・Apacheのどちらにも届いていなかった）。
 * サーバーは画面の接続と無関係にターンを続けるので（#1000）、受信を閉じてもターンは止まりも続きもしない。
 */
export const RELEASE_STREAM_AFTER_MS = 3000;

/**
 * 控えたinterruptを送る（「止める」。#1357）。すぐに届かなければ `releaseStream`（画面の受信を閉じる）を呼んで
 * 接続を空け、もう一度送る。届いたか（控えが残っていないか）と、受信を閉じたかを返す。
 */
export async function deliverInterrupts(options: {
  storage: InterruptStorage | null;
  send: (turnId: string) => Promise<number | null>;
  releaseStream: () => void;
  releaseAfterMs?: number;
}): Promise<{ delivered: boolean; released: boolean }> {
  const { storage, send } = options;
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    options.releaseStream();
  };
  // 送信が上限の後ろで待たされている間に受信を閉じれば、待っている送信がそのまま出ていく
  const timer = setTimeout(release, options.releaseAfterMs ?? RELEASE_STREAM_AFTER_MS);
  try {
    if (!(await flushInterrupts(storage, send))) return { delivered: true, released };
    // 失敗が先に返った（回線の一時断など）。受信を閉じてから1度だけ送り直す。残りは呼び出し側の再送に任せる
    release();
    return { delivered: !(await flushInterrupts(storage, send)), released };
  } finally {
    clearTimeout(timer);
  }
}

/** 再送の間隔（ミリ秒）。使い切ったら、回線の復帰・画面の復帰・次に開いたときまで待つ。 */
export const INTERRUPT_RETRY_DELAYS = [2000, 5000, 10000, 30000, 60000];

/** 実際の送信（ブラウザ）。通信失敗はnull。 */
export async function sendInterrupt(turnId: string): Promise<number | null> {
  try {
    const response = await fetch(`/api/hermes/turns/${encodeURIComponent(turnId)}/interrupt`, {
      method: "POST",
      signal: AbortSignal.timeout(10000),
    });
    return response.status;
  } catch {
    return null;
  }
}

let flushing = false;
/** 待機中の再送ループを今すぐ起こす（新しい控えが増えたとき）。 */
let wake: (() => void) | null = null;

/**
 * 控えを送りきるまで間隔をあけて再送する（画面のコンポーネントが消えても、ページが生きている間は続く）。
 * すでに走っていれば、待機を切り上げて今すぐ送らせる（新しい控えを間隔明けまで待たせない）。
 */
export function startInterruptFlush(storage: InterruptStorage | null): void {
  if (flushing) {
    wake?.();
    return;
  }
  flushing = true;
  void (async () => {
    try {
      for (let attempt = 0; ; attempt += 1) {
        if (!(await flushInterrupts(storage, sendInterrupt))) return;
        const delay = INTERRUPT_RETRY_DELAYS[attempt];
        if (delay === undefined) return;
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, delay);
          wake = () => {
            clearTimeout(timer);
            resolve();
          };
        });
        wake = null;
      }
    } finally {
      flushing = false;
      wake = null;
    }
  })();
}
