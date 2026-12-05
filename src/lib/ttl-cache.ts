/**
 * 短い控え（プロセス内）。**取得の途中で `forget()` された回の結果は覚えない**——書き込みの直前に始まった取得が、
 * 古い値を後から書き戻さないようにする（#1433）。同じ鍵で取得が重なったら、後から始めた方だけが書く。
 */
export function createTtlCache<T>(ttlMs: number, now: () => number = Date.now) {
  const values = new Map<string, { value: T; expiresAt: number }>();
  const latest = new Map<string, symbol>();
  return {
    get(key: string): T | undefined {
      const hit = values.get(key);
      return hit && hit.expiresAt > now() ? hit.value : undefined;
    },
    /** 取得を始める前に呼び、返る関数で結果を書く。 */
    begin(key: string): (value: T) => void {
      const token = Symbol();
      latest.set(key, token);
      return (value) => {
        if (latest.get(key) !== token) return;
        latest.delete(key);
        values.set(key, { value, expiresAt: now() + ttlMs });
      };
    },
    forget(key: string): void {
      values.delete(key);
      latest.delete(key);
    },
  };
}
