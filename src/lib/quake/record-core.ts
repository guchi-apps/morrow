/**
 * 「通知の控えを書く → プッシュを送る」の順序と再試行の判定（#1713）。DB・送信は引数で受ける純粋な部分。
 *
 * 控えは送信より先に書くので、控えだけでは「送り終えた」ことにならない。書く前に `unsent` へ鍵を入れ、
 * 送信まで終わったら外す。途中で例外が出た回は鍵が残り、再実行では既存の行があっても送る
 * （書き込みは成功して応答だけ失われた回も含む）。`unsent` はプロセス内で、再起動をまたいでは再試行しない。
 * `send` は、どの端末へも届かなかった回に例外を投げること（投げなければ送信済みとして鍵を外す。#1717）。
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

export async function recordThenSend<Row>(options: {
  key: string;
  unsent: Set<string>;
  store: AlertStore<Row>;
  /** 送り終えている既存の控えに対して、書き直して送り直すか */
  shouldResend: (existing: Row) => boolean;
  send: () => Promise<unknown>;
}): Promise<void> {
  const { key, unsent, store } = options;
  const existing = await store.find();
  const renew = existing !== null && options.shouldResend(existing);
  if (existing !== null && !unsent.has(key) && !renew) return;

  unsent.add(key);
  if (unsent.size > UNSENT_LIMIT) unsent.delete(unsent.values().next().value as string);
  if (existing !== null) {
    await store.update(existing, renew);
  } else {
    try {
      await store.create();
    } catch (error) {
      if (!store.isDuplicate(error)) throw error;
      unsent.delete(key); // 同時に作られた側が送る
      return;
    }
  }
  await options.send();
  unsent.delete(key);
}
