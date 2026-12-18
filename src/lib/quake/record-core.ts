/**
 * 「通知の控えを書く → プッシュを送る」の順序と再試行の判定（#1713）。DB・送信は引数で受ける純粋な部分。
 *
 * 控えは送信より先に書くので、控えだけでは「送り終えた」ことにならない。書く前に `unsent` へ鍵を入れ、
 * 送信まで終わったら外す。途中で例外が出た回は鍵が残り、再実行では既存の行があっても送る
 * （書き込みは成功して応答だけ失われた回も含む）。`unsent` はプロセス内で、再起動をまたいでは再試行しない。
 * `send` は、どの端末へも届かなかった回に例外を投げること（投げなければ送信済みとして鍵を外す。#1717）。
 *
 * 失敗の後は間隔を `RETRY_DELAYS_MS` の順に広げて再試行し、その間の呼び出しは何もせず `waiting` を返す。
 * 送信の失敗は `MAX_SEND_ATTEMPTS` 回で打ち切る（#1721）。控えの読み書きの失敗は打ち切らない
 * （控えが無いまま諦めるとカードも残らないため。間隔は最後の値で続く）。
 */
export type AlertStore<Row> = {
  find: () => Promise<Row | null>;
  create: () => Promise<unknown>;
  /** `renew` は新しい知らせとして出し直す回（時刻と秘書への伝達状態を戻す）。送信の再試行だけの回は false */
  update: (existing: Row, renew: boolean) => Promise<unknown>;
  /** 一意制約違反か（同時に作られた回だけを見送り、他のDB失敗は再試行へ回す） */
  isDuplicate: (error: unknown) => boolean;
};

const UNSENT_LIMIT = 200;

/** 失敗のたびに広げる再試行の間隔。速報の通知の期限（発震から10分）に収まる長さにする */
export const RETRY_DELAYS_MS = [10_000, 30_000, 90_000, 270_000];
export const MAX_SEND_ATTEMPTS = RETRY_DELAYS_MS.length + 1;

export type Retry = {
  failures: number;
  sendFailures: number;
  /** この時刻までは何もしない。打ち切った後は Infinity */
  retryAt: number;
  /** 出し直し（`shouldResend`）の回の再試行か */
  renew: boolean;
};

export async function recordThenSend<Row>(options: {
  key: string;
  unsent: Map<string, Retry>;
  store: AlertStore<Row>;
  /** 送り終えている既存の控えに対して、書き直して送り直すか */
  shouldResend: (existing: Row) => boolean;
  send: () => Promise<unknown>;
  /** 送信を打ち切った回に1回だけ呼ぶ */
  onGiveUp?: () => void;
  now?: () => number;
}): Promise<"done" | "waiting"> {
  const { key, unsent, store, now = Date.now } = options;
  const existing = await store.find();
  const renew = existing !== null && options.shouldResend(existing);
  let retry = unsent.get(key);
  if (existing !== null && !retry && !renew) return "done";
  // 新しく出し直す回は、前の知らせの待ち時間・打ち切りを引き継がない
  if (retry && renew && !retry.renew) retry = undefined;
  if (retry && now() < retry.retryAt) return retry.retryAt === Infinity ? "done" : "waiting";

  retry ??= { failures: 0, sendFailures: 0, retryAt: 0, renew };
  unsent.set(key, retry);
  if (unsent.size > UNSENT_LIMIT) unsent.delete(unsent.keys().next().value as string);

  let sending = false;
  try {
    if (existing !== null) {
      await store.update(existing, renew);
    } else {
      try {
        await store.create();
      } catch (error) {
        if (!store.isDuplicate(error)) throw error;
        unsent.delete(key); // 同時に作られた側が送る
        return "done";
      }
    }
    sending = true;
    await options.send();
  } catch (error) {
    retry.failures += 1;
    if (sending) retry.sendFailures += 1;
    const giveUp = retry.sendFailures >= MAX_SEND_ATTEMPTS;
    retry.retryAt = giveUp ? Infinity : now() + RETRY_DELAYS_MS[Math.min(retry.failures, RETRY_DELAYS_MS.length) - 1];
    if (giveUp) options.onGiveUp?.();
    throw error;
  }
  unsent.delete(key);
  return "done";
}

/**
 * 1件ずつ順に処理し、まとめた結果を返す（#1725）。1件の失敗で残りを止めず、最初の失敗を最後に投げる。
 * 待ち時間中の件があれば `waiting`——届け終えていないので、呼び出し側は連続失敗の数を戻さないこと
 */
export async function recordEach<Item>(items: Item[], handle: (item: Item) => Promise<"done" | "waiting">): Promise<"done" | "waiting"> {
  let result: "done" | "waiting" = "done";
  const failures: unknown[] = [];
  for (const item of items) {
    try {
      if ((await handle(item)) === "waiting") result = "waiting";
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length > 0) throw failures[0];
  return result;
}
