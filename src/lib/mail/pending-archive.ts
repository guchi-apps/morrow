/**
 * 結果をまだ受け取っていないアーカイブの控え（#1192）。アプリを閉じる・通信が切れると、
 * サーバーに届いたか・終わったかが分からないので、戻ったときに同じ `opId` で問い合わせ直す。
 *
 * 持つのは `opId`・メールID・既読の要否・時刻と、結果未確認の印だけ。サーバーが結果を覚えている時間（10分）を過ぎたら捨て、
 * 一覧を正とする（後から勝手にアーカイブしない）。受信トレイへ戻す・ゴミ箱へ移したメールは控えから外す。
 *
 * **控えにあるメールは一覧から隠す**（#1518。`pendingIds()`）。サーバーの列で処理を待つ間に一覧を作り直すと
 * （本文を開いて戻る・再読み込み）、まだINBOXの付いた行が戻り、アーカイブされていないように見えたため。
 *
 * **確かめ直しを使い切って結果が分からない控え（`unconfirmed`）は隠さない**（#1522）。「操作できませんでした」と
 * 出した行が後から消えないように、一覧を正とする。控えは残り、次に確かめ直す間はまた隠す。
 */

export const PENDING_ARCHIVE_TTL_MS = 10 * 60 * 1000;

export type PendingArchive = { opId: string; ids: string[]; markRead: boolean; at: number; unconfirmed?: boolean };

function isEntry(value: unknown): value is PendingArchive {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.opId === "string" &&
    typeof v.markRead === "boolean" &&
    typeof v.at === "number" &&
    Array.isArray(v.ids) &&
    v.ids.length > 0 &&
    v.ids.every((id) => typeof id === "string")
  );
}

export function prunePending(list: unknown, nowMs: number): PendingArchive[] {
  if (!Array.isArray(list)) return [];
  return list.filter(isEntry).filter((e) => nowMs - e.at >= 0 && nowMs - e.at < PENDING_ARCHIVE_TTL_MS);
}

/** 結果を待っている控えのメールID（一覧から隠す分）。結果未確認の控えは含めない。 */
export function pendingIds(list: PendingArchive[]): Set<string> {
  return new Set(list.filter((e) => !e.unconfirmed).flatMap((e) => e.ids));
}

/** 指定のメールを控えから外す。メールが無くなった控えは消す。 */
export function withoutIds(list: PendingArchive[], ids: string[]): PendingArchive[] {
  const drop = new Set(ids);
  return list
    .map((e) => ({ ...e, ids: e.ids.filter((id) => !drop.has(id)) }))
    .filter((e) => e.ids.length > 0);
}

type Storage = { getItem(key: string): string | null; setItem(key: string, value: string): void };

const KEY = "morrow:mail-pending-archive";

/** 保存先（localStorage）が使えないときは、この画面のメモリだけで動く。 */
export function createPendingStore(storage: () => Storage, now: () => number = Date.now) {
  let memory: PendingArchive[] = [];
  let broken = false;
  const listeners = new Set<() => void>();

  function list(): PendingArchive[] {
    if (!broken) {
      try {
        memory = JSON.parse(storage().getItem(KEY) ?? "[]") as PendingArchive[];
      } catch {
        // 読めなければメモリの控えを使う
      }
    }
    return prunePending(memory, now());
  }

  function write(next: PendingArchive[]) {
    memory = next;
    try {
      storage().setItem(KEY, JSON.stringify(next));
      broken = false;
    } catch {
      broken = true;
    }
    listeners.forEach((l) => l());
  }

  return {
    list,
    get: (opId: string) => list().find((e) => e.opId === opId) ?? null,
    /** 足す。同じメールの結果未確認の控えは、押し直したこの1件に置き換える（古い方を後から送り直さない）。 */
    add(entry: PendingArchive) {
      const current = list();
      const stale = current.filter((e) => e.unconfirmed);
      write([...current.filter((e) => !e.unconfirmed), ...withoutIds(stale, entry.ids), entry]);
    },
    setUnconfirmed(opId: string, unconfirmed: boolean) {
      const current = list();
      if (!current.some((e) => e.opId === opId && Boolean(e.unconfirmed) !== unconfirmed)) return;
      write(current.map((e) => (e.opId === opId ? { ...e, unconfirmed } : e)));
    },
    remove(opId: string) {
      write(list().filter((e) => e.opId !== opId));
    },
    dropIds(ids: string[]) {
      write(withoutIds(list(), ids));
    },
    /** 控えが変わったら呼ぶ（この画面での追加・削除だけ）。 */
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
