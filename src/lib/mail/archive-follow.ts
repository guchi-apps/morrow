/**
 * 送ったアーカイブを結果が出るまで追う部分（#1192・#1382）。通信・待ち時間・控えは呼び出し側から渡す。
 *
 * 追うのをやめる理由は「失敗」と分ける。控えが消えた回は、赤字で知らせる失敗ではない:
 * - `expired`: 控えの期限（10分）を過ぎた。結果は分からないので、一覧を取り直して実際の状態を出す。再送はしない
 * - `withdrawn`: 受信トレイへ戻す・ゴミ箱へ移して取り下げた。後の操作の表示を上書きしない
 */

import { PENDING_ARCHIVE_TTL_MS, type PendingArchive } from "./pending-archive.ts";

export type GoneReason = "expired" | "withdrawn";

export type SendResult =
  | { ok: true; done: string }
  /** `unknown` は結果が分からない（控えは残し、結果未確認の印を付ける。#1522）。 */
  | { ok: false; error: string; markedRead?: boolean; unknown?: boolean; gone?: undefined }
  | { ok: false; gone: GoneReason };

export type Reply = Exclude<SendResult, { gone: GoneReason }> | "running";

const POLL_MS = 1500;
/** 通信できないときに間をあけて確かめ直す回数と間隔。 */
const RETRY_DELAYS_MS = [1000, 3000, 8000];

export type FollowDeps = {
  get(opId: string): PendingArchive | null;
  remove(opId: string): void;
  setUnconfirmed(opId: string, unconfirmed: boolean): void;
  request(entry: PendingArchive): Promise<Reply>;
  pause(ms: number): Promise<void>;
  now?: () => number;
};

export async function followArchive(entry: PendingArchive, deps: FollowDeps): Promise<SendResult> {
  const { opId, at } = entry;
  const now = deps.now ?? Date.now;
  // 控えが消えた理由。期限内に消えていれば取り下げ（時計が戻った場合は期限切れ扱いで取り直す）
  const gone = (): SendResult => {
    const age = now() - at;
    return { ok: false, gone: age >= 0 && age < PENDING_ARCHIVE_TTL_MS ? "withdrawn" : "expired" };
  };
  // 確かめ直す間は、また結果待ちとして扱う
  deps.setUnconfirmed(opId, false);
  let failures = 0;
  for (;;) {
    const current = deps.get(opId);
    if (!current) return gone();
    const reply = await deps.request(current);
    if (reply === "running") {
      failures = 0;
      await deps.pause(POLL_MS);
      continue;
    }
    // 返事を待つ間に控えが消えた回。取り下げたなら結果は使わず、期限切れなら分かった結果だけを使う
    if (!deps.get(opId)) {
      const left = gone();
      if (!left.ok && (left.gone === "withdrawn" || (!reply.ok && reply.unknown))) return left;
    }
    if (!reply.ok && reply.unknown) {
      const delay = RETRY_DELAYS_MS[failures];
      if (delay === undefined) {
        deps.setUnconfirmed(opId, true);
        return reply;
      }
      failures += 1;
      await deps.pause(delay);
      continue;
    }
    deps.remove(opId);
    return reply;
  }
}
