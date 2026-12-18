/**
 * サーバーから送ったアイコンのバッジ件数の控え（#1729。純粋なロジック）。プロセス内だけで、再起動で消える。
 *
 * バッジの通知は保管させない（圏外の端末には届かないのに200が返る）ので、同じ件数でも期限が過ぎれば送り直す。
 * 端末側の数字がサーバーの知らないところで変わる契機（開いた画面の更新・設定の変更・端末の登録）では
 * `forgetSentBadge()` で控えを消す。世代を進めるので、消す前に数え始めた回の控えは残らない。
 */

export const BADGE_RESEND_MS = 15 * 60_000;

type Entry = { generation: number; count: number | null; sentAt: number };

// Route Handlerごとに別のモジュールを持つことがあるので、globalThisに置く
const globalKey = "__morrowSentBadges";
function store(): Map<string, Entry> {
  const g = globalThis as unknown as Record<string, Map<string, Entry> | undefined>;
  return (g[globalKey] ??= new Map());
}

export function badgeGeneration(userId: string): number {
  return store().get(userId)?.generation ?? 0;
}

export function forgetSentBadge(userId: string): void {
  store().set(userId, { generation: badgeGeneration(userId) + 1, count: null, sentAt: 0 });
}

export function shouldSendBadge(userId: string, count: number, now: number = Date.now()): boolean {
  const entry = store().get(userId);
  return !entry || entry.count !== count || now - entry.sentAt >= BADGE_RESEND_MS;
}

/** 送れた件数を控える。`generation` は数え始める前の `badgeGeneration()`。 */
export function rememberSentBadge(userId: string, count: number, generation: number, now: number = Date.now()): void {
  if (badgeGeneration(userId) !== generation) return;
  store().set(userId, { generation, count, sentAt: now });
}
