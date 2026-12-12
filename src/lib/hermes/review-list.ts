/**
 * チャット画面の記憶・スキルの確認カード（#1354）の並び。**純粋**（`test/hermes-review-list.test.ts`）。
 *
 * 確認待ちは会話ごとではなくHermesのprofile全体で1つの並び。チャットは取り直しのたびに並べ直し、
 * この画面で押した結果のカードは、サーバーの一覧から消えても次の指示を送るまで残す。
 */
import type { PendingMemory } from "./memory-core.ts";
import type { PendingSkill } from "./skill-core.ts";

export type ReviewAction = "approve" | "discard";

export type ChatReview = { key: string; createdAt: number | null; resolved: ReviewAction | null } & (
  | { kind: "memory"; memory: PendingMemory }
  | { kind: "skill"; skill: PendingSkill }
);

/** 取り直した結果。`null` は「取れなかった」（「無い」と混ぜない）。 */
export type ReviewFetch = { memories: PendingMemory[] | null; skills: PendingSkill[] | null };

/**
 * いまの並びへ取り直した結果を当てる。取れなかった種類は前のカードを残し、
 * 結果を出しているカードは残す（取り直しが押す前の一覧を返しても、確認待ちへ戻さない）。
 */
export function mergeReviews(current: readonly ChatReview[], fetched: ReviewFetch): ChatReview[] {
  const kept = current.filter((review) => review.resolved !== null || (review.kind === "memory" ? fetched.memories : fetched.skills) === null);
  const keys = new Set(kept.map((review) => review.key));
  const added: ChatReview[] = [
    ...(fetched.memories ?? []).map(
      (memory): ChatReview => ({ kind: "memory", key: `memory:${memory.id}`, createdAt: memory.createdAt, resolved: null, memory }),
    ),
    ...(fetched.skills ?? []).map(
      (skill): ChatReview => ({ kind: "skill", key: `skill:${skill.id}`, createdAt: skill.createdAt, resolved: null, skill }),
    ),
  ].filter((review) => !keys.has(review.key));
  return [...kept, ...added].sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0));
}

export function resolveReview(current: readonly ChatReview[], key: string, action: ReviewAction): ChatReview[] {
  return current.map((review) => (review.key === key ? { ...review, resolved: action } : review));
}

/** 次の指示を送ったら、結果を出し終えたカードは片付ける。 */
export function dropResolved(current: readonly ChatReview[]): ChatReview[] {
  return current.some((review) => review.resolved !== null) ? current.filter((review) => review.resolved === null) : [...current];
}

export interface ReviewWording {
  heading: string;
  approveLabel: string;
  rejectLabel: string;
  /** 押した後に足す一言。 */
  note: string | null;
}

/** 追加（新規作成）だけの案は「保存」「登録」、書き換え・削除が混ざる案は「変更」と呼ぶ。 */
export function reviewWording(kind: "memory" | "skill", addOnly: boolean, resolved: ReviewAction | null): ReviewWording {
  const question =
    kind === "memory"
      ? addOnly ? "記憶に保存しますか？" : "記憶を変更しますか？"
      : addOnly ? "スキルに登録しますか？" : "スキルを変更しますか？";
  const done =
    kind === "memory"
      ? addOnly ? "記憶に保存しました" : "記憶を変更しました"
      : addOnly ? "スキルに登録しました" : "スキルを変更しました";
  const approveLabel = !addOnly ? "変更する" : kind === "memory" ? "保存する" : "登録する";
  const rejectLabel = !addOnly ? "変更しない" : kind === "memory" ? "保存しない" : "登録しない";
  if (resolved === "approve") {
    return { heading: done, approveLabel, rejectLabel, note: kind === "memory" ? "時間を空けた後の発言から効きます。" : null };
  }
  if (resolved === "discard") {
    const heading = !addOnly ? "変更しませんでした" : kind === "memory" ? "保存しませんでした" : "登録しませんでした";
    return { heading, approveLabel, rejectLabel, note: null };
  }
  return { heading: question, approveLabel, rejectLabel, note: null };
}
