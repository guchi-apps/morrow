/**
 * 鍵ごとに1つずつ通す、プロセス内の順番待ち（#1572。純粋）。返る関数を呼ぶと次の番が進む。
 * PM2は1プロセスなので、DBの錠は持たない。
 */
export function createKeyedLock() {
  const tails = new Map<string, Promise<void>>();
  return async function acquire(key: string): Promise<() => void> {
    const previous = tails.get(key) ?? Promise.resolve();
    let release!: () => void;
    const mine = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.then(() => mine);
    tails.set(key, tail);
    void tail.then(() => {
      if (tails.get(key) === tail) tails.delete(key);
    });
    await previous;
    return release;
  };
}
