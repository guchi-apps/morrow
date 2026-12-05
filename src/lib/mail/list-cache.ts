/**
 * メール一覧の短期キャッシュ（#823。純粋なロジック。AIDEには触れない）。
 *
 * 本文から一覧へ戻るたびにAIDEから取り直すと遅いので、画面用の一覧だけ利用者×検索条件でプロセス内に持つ。
 * - 新鮮（FRESH_MS）なら即返す。古い（STALE_MS以内）なら即返しつつ裏で取り直す（stale-while-revalidate）
 * - 古い値を返した回は `stale: true` を付ける。画面は `waitFresh` の呼び出しで取り直しを待ってから差し替える（#1389）
 * - **保存してよいのは成功かつ `partial` でない結果だけ。** 失敗・欠落は保存せず、古い値としても返さない
 * - 既読・未読・アーカイブは捨てずに `patchMailList()` で反映して「古い」扱いにする（#1389。本文から戻るたびに
 *   AIDEの取得を待たせない）。反映は2分覚え、取り直した結果にも当てる（Gmailの反映遅れで戻らないように）
 * - 利用者ごとに世代番号を持ち、`invalidateMailList()` で進める。取得開始時と完了時で世代が違えば保存しない
 *   （操作の後に、破棄前の古い一覧が裏更新で復活しない）
 * - 返すときは `messages` を複製する（呼び出し側が代入で書き換えても共有値を壊さない）
 * - DB・ログには残さない。再起動で消える
 */

import { applyMailListOp, type MailListOp } from "./list-ops.ts";

export const MAIL_LIST_FRESH_MS = 60_000;
export const MAIL_LIST_STALE_MS = 10 * 60_000;
export const MAIL_LIST_OP_TTL_MS = 2 * 60_000;
const MAX_ENTRIES = 100;

type Page = { partial: boolean; messages: unknown[] };
type Outcome<T, F extends { ok: false } = { ok: false }> = { ok: true; value: T } | F;

type Entry<T> = { value: T; at: number; gen: number };
type RecentOp = { op: MailListOp; ids: Set<string>; at: number };

type Store = {
  entries: Map<string, Entry<unknown>>;
  inflight: Map<string, Promise<Outcome<unknown, { ok: false }>>>;
  generations: Map<string, number>;
  ops: Map<string, RecentOp[]>;
};

// Next.jsはページとRoute Handlerで別のモジュールを持つことがあるので、globalThisに置く
const globalKey = "__morrowMailListCache";
function store(): Store {
  const g = globalThis as unknown as Record<string, Store | undefined>;
  return (g[globalKey] ??= { entries: new Map(), inflight: new Map(), generations: new Map(), ops: new Map() });
}

function generation(userId: string): number {
  return store().generations.get(userId) ?? 0;
}

/** その利用者の一覧キャッシュを捨てる（既読・アーカイブ・新着確認の後に呼ぶ）。 */
export function invalidateMailList(userId: string): void {
  const s = store();
  s.generations.set(userId, generation(userId) + 1);
  for (const key of [...s.entries.keys()]) if (key.startsWith(`${userId}\u0000`)) s.entries.delete(key);
  for (const key of [...s.inflight.keys()]) if (key.startsWith(`${userId}\u0000`)) s.inflight.delete(key);
}

/** 鍵の検索条件（`[view, ...]` のJSON）から表示を読む。 */
function viewOf(key: string): string {
  try {
    const parsed = JSON.parse(key.split("\u0000")[2] ?? "") as unknown;
    return Array.isArray(parsed) && typeof parsed[0] === "string" ? parsed[0] : "inbox";
  } catch {
    return "inbox";
  }
}

function recentOps(userId: string, now: number): RecentOp[] {
  return (store().ops.get(userId) ?? []).filter((item) => now - item.at < MAIL_LIST_OP_TTL_MS);
}

function applyOps<T extends Page>(value: T, view: string, ops: RecentOp[]): T {
  if (ops.length === 0) return value;
  return { ...value, messages: ops.reduce((rows, { op, ids }) => applyMailListOp(rows, view, op, ids), value.messages) };
}

/**
 * 覚えている反映から、そのメールの分を外す。後の操作が打ち消すとき（既読⇔未読、受信トレイへ戻す・ゴミ箱）に使う。
 * `only` を渡すと、その種類の反映だけから外す。
 */
export function forgetMailListOps(userId: string, ids: string[], only?: MailListOp[]): void {
  const s = store();
  const next = (s.ops.get(userId) ?? []).map((item) =>
    only && !only.includes(item.op) ? item : { ...item, ids: new Set([...item.ids].filter((id) => !ids.includes(id))) },
  );
  s.ops.set(userId, next.filter((item) => item.ids.size > 0));
}

/**
 * 既読・未読・アーカイブをキャッシュへ反映し、「古い」扱いにする（次に返すときに裏で取り直す）。
 * 世代を進めるので、操作の前に走り出した取得の結果は保存しない。
 * 未読に戻したメールは未読ビューに行を足せないので、そのビューだけ捨てる。
 */
export function patchMailList(userId: string, op: MailListOp, ids: string[], now: number = Date.now()): void {
  const s = store();
  forgetMailListOps(userId, ids, op === "archive" ? ["archive"] : ["read", "unread"]);
  const added: RecentOp = { op, ids: new Set(ids), at: now };
  s.ops.set(userId, [...recentOps(userId, now), added]);
  const gen = generation(userId) + 1;
  s.generations.set(userId, gen);
  for (const key of [...s.inflight.keys()]) if (key.startsWith(`${userId}\u0000`)) s.inflight.delete(key);
  for (const [key, entry] of [...s.entries]) {
    if (!key.startsWith(`${userId}\u0000`)) continue;
    const view = viewOf(key);
    // 前の世代の残りは作り直さない
    if (entry.gen !== gen - 1 || (op === "unread" && view === "unread")) {
      s.entries.delete(key);
      continue;
    }
    s.entries.set(key, { value: applyOps(entry.value as Page, view, [added]), at: Math.min(entry.at, now - MAIL_LIST_FRESH_MS), gen });
  }
}

function clone<T extends Page>(value: T): T {
  return { ...value, messages: [...value.messages] };
}

export function mailListKey(userId: string, email: string | null, query: string): string {
  return `${userId}\u0000${email ?? ""}\u0000${query}`;
}

/**
 * `fetcher` の結果を鍵ごとに共有・保存する。`userId` は世代の管理に使う。
 * `waitFresh` は、古い値があるときにそれを返さず取り直しを待つ。取り直しが失敗・欠落なら古い値も捨てる
 * （続く画面の読み込みが直接取得して、失敗・欠落をそのまま出すように）。
 */
export async function cachedMailList<T extends Page, F extends { ok: false }>(
  userId: string,
  key: string,
  fetcher: () => Promise<Outcome<T, F>>,
  now: number = Date.now(),
  options: { waitFresh?: boolean } = {},
): Promise<Outcome<T & { stale?: boolean }, F>> {
  const s = store();
  const hit = s.entries.get(key) as Entry<T> | undefined;
  const gen = generation(userId);
  const usable = hit && hit.gen === gen && now - hit.at < MAIL_LIST_STALE_MS;

  const refresh = (): Promise<Outcome<T, F>> => {
    const running = s.inflight.get(key) as Promise<Outcome<T, F>> | undefined;
    if (running) return running;
    const startGen = generation(userId);
    const promise = fetcher()
      .then((raw): Outcome<T, F> => {
        const result = raw.ok ? { ok: true as const, value: applyOps(raw.value, viewOf(key), recentOps(userId, now)) } : raw;
        if (result.ok && !result.value.partial && generation(userId) === startGen) {
          if (s.entries.size >= MAX_ENTRIES) s.entries.delete(s.entries.keys().next().value as string);
          s.entries.set(key, { value: result.value, at: now, gen: startGen });
        }
        return result;
      })
      .finally(() => {
        if (s.inflight.get(key) === promise) s.inflight.delete(key);
      });
    s.inflight.set(key, promise);
    return promise;
  };

  if (usable) {
    const stale = now - hit.at >= MAIL_LIST_FRESH_MS;
    if (!stale) return { ok: true, value: clone(hit.value) };
    if (!options.waitFresh) {
      void refresh().catch(() => undefined);
      return { ok: true, value: { ...clone(hit.value), stale: true } };
    }
  }
  const result = await refresh();
  if (options.waitFresh && (!result.ok || result.value.partial)) s.entries.delete(key);
  return result.ok ? { ok: true, value: clone(result.value) } : result;
}

/** テスト用。 */
export function resetMailListCache(): void {
  const s = store();
  s.entries.clear();
  s.inflight.clear();
  s.generations.clear();
  s.ops.clear();
}
