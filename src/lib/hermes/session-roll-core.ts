/**
 * 裏のHermesセッションを区切る判定（#1564。純粋）。
 *
 * 画面は会話1本に見せ、裏のセッションは作り直して作業メモ（`work-note-core.ts`）を引き継ぐ。理由は2つ:
 * ①記憶は会話の開始時に固定されるので、新しく覚えた内容が効くのは新しいセッションから
 * ②セッションが伸びると毎回の入力が増えて利用枠が早く減る。
 * 指示文（SOUL.md）も会話の開始時に固定されるので、書き換えた後は区切る（#1758。新しいカードを秘書が知らないままになる）。
 * 実行中・回答待ち（承認・質問）の間は切り替えない（呼び出し側が `busy` で渡す）。
 */

/** 最後のターンからこれだけ空いたら区切る（3時間）。 */
export const ROLL_IDLE_MS = 3 * 60 * 60 * 1000;
/** セッションへ送った入力の累計がこれを超えたら区切る（文字数）。 */
export const ROLL_INPUT_CHARS = 40_000;

export type RollReason = "date" | "idle" | "size" | "instructions";

export interface RollInput {
  now: Date;
  /** 現行セッションが無ければnull（最初の発言。区切りではなく新規作成）。 */
  current: { lastTurnAt: Date | null; createdAt: Date; inputChars: number } | null;
  /** 実行中のターン・回答待ちがある。 */
  busy: boolean;
  /** 指示文を最後に書き換えた時刻。分からなければnull・省略。 */
  instructionsUpdatedAt?: Date | null;
}

/** 日本時間の日付（YYYY-MM-DD）。 */
export function jstDay(date: Date): string {
  return new Date(date.getTime() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

/** 区切る理由。区切らないならnull。 */
export function rollReason(input: RollInput): RollReason | null {
  const { now, current, busy, instructionsUpdatedAt } = input;
  if (!current || busy) return null;
  const last = current.lastTurnAt ?? current.createdAt;
  if (jstDay(last) !== jstDay(now)) return "date";
  if (now.getTime() - last.getTime() > ROLL_IDLE_MS) return "idle";
  if (current.inputChars > ROLL_INPUT_CHARS) return "size";
  if (instructionsUpdatedAt && instructionsUpdatedAt.getTime() > current.createdAt.getTime()) return "instructions";
  return null;
}

/**
 * 利用者が「新しいセッションにする」を押した印（#1663）。現行の入力の累計をこの値にすると、次の送信で
 * `rollReason()` が区切る（DBの列は増やさない。実行中なら区切らない条件もそのまま効く）。
 */
export const ROLL_REQUESTED_CHARS = ROLL_INPUT_CHARS + 1;

/** 設定の画面に出すセッションの状態。`pending`は次の送信で区切る（手動の印・自動の条件のどちらでも）。 */
export type SessionState = "none" | "busy" | "pending" | "ready";

export function sessionState(input: RollInput): SessionState {
  if (input.busy) return "busy";
  if (!input.current) return "none";
  return rollReason(input) ? "pending" : "ready";
}
