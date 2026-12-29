/**
 * 「近くのお店」の検索の回数制限（#1869）。検索は呼ぶたびに課金の対象で、結果は保存できないため、
 * カードが描き直されると同じ検索がもう一度呼ばれる。利用者ごとに直近10分の回数で止める（記録はプロセス内だけ）。
 * 1日の総量はGoogle Cloud側の上限（`docs/external-tool-contracts.md`）が持つ。
 */

export const PLACES_LIMIT = 10;
export const PLACES_LIMIT_WINDOW_MS = 10 * 60_000;

const recent = new Map<string, number[]>();

/** 呼んでよければ1回ぶん数えて true。断った回は数えない。 */
export function takePlacesSlot(userId: string, now: number): boolean {
  const times = (recent.get(userId) ?? []).filter((time) => now - time < PLACES_LIMIT_WINDOW_MS);
  const allowed = times.length < PLACES_LIMIT;
  if (allowed) times.push(now);
  recent.set(userId, times);
  return allowed;
}
