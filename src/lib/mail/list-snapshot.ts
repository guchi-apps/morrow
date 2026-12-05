/**
 * 直前に表示したメール一覧の控え（#1389。純粋）。本文から戻った瞬間に出すためだけのもので、
 * **ブラウザのメモリにしか持たない**（端末にもDBにも残さない。再読み込み・ログアウトの画面遷移で消える）。
 */

import { applyMailListOp, isMailListOp } from "./list-ops.ts";

export const LIST_SNAPSHOT_TTL_MS = 30 * 60_000;

export type ListSnapshot<Row = unknown> = { rows: Row[]; nowMs: number };

type Stored = ListSnapshot & { view: string };

const snapshots = new Map<string, Stored>();

const keyOf = (view: string, account: string | null) => `${view}\u0000${account ?? ""}`;

export function saveListSnapshot(view: string, account: string | null, snapshot: ListSnapshot): void {
  snapshots.set(keyOf(view, account), { ...snapshot, view });
}

export function forgetListSnapshot(view: string, account: string | null): void {
  snapshots.delete(keyOf(view, account));
}

export function readListSnapshot<Row>(view: string, account: string | null, now: number = Date.now()): ListSnapshot<Row> | null {
  const hit = snapshots.get(keyOf(view, account));
  if (!hit || now - hit.nowMs >= LIST_SNAPSHOT_TTL_MS) return null;
  return hit as unknown as ListSnapshot<Row>;
}

/** 画面で行った整理操作を控えへ反映する。行の増減が分からない操作（受信トレイへ戻す・ゴミ箱など）は控えを捨てる。 */
export function applyToListSnapshots(action: string, ids: string[]): void {
  if (!isMailListOp(action)) {
    snapshots.clear();
    return;
  }
  const set = new Set(ids);
  for (const [key, stored] of snapshots) {
    if (action === "unread" && stored.view === "unread") snapshots.delete(key);
    else snapshots.set(key, { ...stored, rows: applyMailListOp(stored.rows, stored.view, action, set) });
  }
}

/**
 * サーバー側で実行したアーカイブ（チャットの確認カード）を控えへ反映する（#1403）。
 * 成功なら既読にしてアーカイブ（サーバーと同じ順）。失敗・一部だけ・結果が分からない回は控えを捨てる。
 */
export function applyArchiveToListSnapshots(ids: string[], done: boolean): void {
  if (!done) {
    snapshots.clear();
    return;
  }
  applyToListSnapshots("read", ids);
  applyToListSnapshots("archive", ids);
}
