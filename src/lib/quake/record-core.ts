/**
 * 「通知の控えを書く → プッシュを送る」の順序と再試行の判定（#1713）。DB・送信は引数で受ける純粋な部分。
 *
 * 控えは送信より先に書くので、控えだけでは「送り終えた」ことにならない。書く前に `unsent` へ鍵を入れ、
 * 送信まで終わったら外す。途中で例外が出た回は鍵が残り、再実行では既存の行があっても送る
 * （書き込みは成功して応答だけ失われた回も含む）。`unsent` はプロセス内で、再起動をまたいでは再試行しない。
 */
export type AlertStore<Row> = {
  find: () => Promise<Row | null>;
  create: () => Promise<unknown>;
  update: (existing: Row) => Promise<unknown>;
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
  if (existing !== null && !unsent.has(key) && !options.shouldResend(existing)) return;

  unsent.add(key);
  if (unsent.size > UNSENT_LIMIT) unsent.delete(unsent.values().next().value as string);
  if (existing !== null) {
    await store.update(existing);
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
