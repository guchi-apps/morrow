/**
 * 気温の昨日との比較（#651）。純粋関数（クライアントからもimportするのでPrismaなどを持ち込まない）。
 */
/** この差（℃）以内は「同じくらい」。 */
export const SAME_WITHIN = 1;

/** この差（℃）以上は「かなり」（#1109）。 */
export const BIG_DIFF = 5;

export type DiffLevel = "much-warmer" | "warmer" | "same" | "colder" | "much-colder";

/** 昨日との差（今−昨日。℃）を5段階にする。±SAME_WITHIN以内は同じ、±BIG_DIFF以上はかなり。 */
export function diffLevel(diff: number): DiffLevel {
  if (Math.abs(diff) <= SAME_WITHIN) return "same";
  if (diff > 0) return diff >= BIG_DIFF ? "much-warmer" : "warmer";
  return diff <= -BIG_DIFF ? "much-colder" : "colder";
}
