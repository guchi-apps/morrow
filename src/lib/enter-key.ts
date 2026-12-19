/** Enter の判定に要るキー入力の一部。 */
export type EnterKeyInput = {
  key: string;
  shiftKey: boolean;
  /** 日本語入力の変換中。 */
  isComposing: boolean;
};

/**
 * 入力欄で押したキーを送信として扱うか（#1745）。
 * 画面のキーボードには Shift+Enter に当たる改行が無いので、タッチが主な端末
 * （`coarsePointer`＝`pointer: coarse`）では Enter を改行のままにし、送信はボタンだけにする。
 */
export function shouldSendOnEnter(input: EnterKeyInput, coarsePointer: boolean): boolean {
  return input.key === "Enter" && !input.shiftKey && !input.isComposing && !coarsePointer;
}
