/**
 * チャットの音声入力（#1313）のうち、DOM・ブラウザに触れない部分。`test/speech-input.test.ts` が固定する。
 *
 * 殻（`ios/Morrow/SpeechProvider.swift` の `morrowSpeech`）の返事・イベントの形と、入力欄へ差し込む文字の組み立て。
 * 名前・形を変えるときはSwift側と揃える。
 */

export const NATIVE_SPEECH_HANDLER = "morrowSpeech";
export const NATIVE_SPEECH_EVENT = "morrow-speech";

/** 聞き取りを終えた理由のうち、利用者へ知らせるもの。 */
export type SpeechError = "denied" | "unavailable" | "no_speech" | "failed";

export type SpeechEvent = { type: "text"; text: string } | { type: "end"; error?: SpeechError };

/** 殻の `start` の返事。開始できれば回の番号（イベントの `id` と突き合わせる）。 */
export function readNativeStartReply(value: unknown): { ok: true; id: number } | { ok: false; error: SpeechError } {
  if (!value || typeof value !== "object") return { ok: false, error: "failed" };
  const reply = value as Record<string, unknown>;
  if (reply.status === "started" && typeof reply.id === "number" && Number.isInteger(reply.id) && reply.id > 0) {
    return { ok: true, id: reply.id };
  }
  if (reply.status === "denied") return { ok: false, error: "denied" };
  if (reply.status === "unavailable") return { ok: false, error: "unavailable" };
  return { ok: false, error: "failed" };
}

/** 殻のイベント（`CustomEvent` の `detail`）を読む。別の回・形の読めない値はnull。 */
export function readNativeSpeechEvent(detail: unknown, id: number): SpeechEvent | null {
  if (!detail || typeof detail !== "object") return null;
  const event = detail as Record<string, unknown>;
  if (event.id !== id) return null;
  if (event.type === "text") {
    return typeof event.text === "string" ? { type: "text", text: event.text } : null;
  }
  if (event.type === "end") {
    if (event.error === "no_speech" || event.error === "failed") return { type: "end", error: event.error };
    return { type: "end" };
  }
  return null;
}

/** Web Speech APIの `error` の値を読み替える。`aborted` は自分で止めた回なので知らせない。 */
export function webSpeechErrorOf(code: unknown): SpeechError | null {
  switch (code) {
    case "aborted":
      return null;
    case "not-allowed":
    case "service-not-allowed":
      return "denied";
    case "no-speech":
      return "no_speech";
    case "language-not-supported":
      return "unavailable";
    default:
      return "failed";
  }
}

/** Web Speech APIの結果の並び（`event.results`）から、その回の全文を作る。 */
export function transcriptOf(results: ArrayLike<ArrayLike<{ transcript: string }>>): string {
  let text = "";
  for (let i = 0; i < results.length; i += 1) {
    text += results[i]?.[0]?.transcript ?? "";
  }
  return text;
}

const ASCII_WORD = /[A-Za-z0-9]/;

/**
 * 聞き取る前に入力欄にあった文字（`base`）の後ろへ、聞き取った文字を足す。
 * 日本語は詰め、英数字どうしが接するときだけ空白を挟む。前後の空白は聞き取った側だけ落とす。
 */
export function joinTranscript(base: string, spoken: string): string {
  const text = spoken.trim();
  if (text === "") return base;
  if (base === "" || /\s$/.test(base)) return base + text;
  const needsSpace = ASCII_WORD.test(base.slice(-1)) && ASCII_WORD.test(text[0] ?? "");
  return base + (needsSpace ? " " : "") + text;
}

/** 利用者へ出す一言。 */
export function speechErrorMessage(error: SpeechError, nativeApp: boolean): string {
  switch (error) {
    case "denied":
      return nativeApp
        ? "マイクか音声認識が許可されていません。設定アプリのMorrowで許可してください"
        : "マイクの使用が許可されていません。ブラウザの設定で許可してください";
    case "unavailable":
      return "この端末では音声入力を使えません";
    case "no_speech":
      return "聞き取れませんでした";
    case "failed":
      return "音声認識を開始できませんでした";
  }
}

/** 1回の聞き取りの上限（殻と揃える。Web Speech APIはこちらで止める）。 */
export const SPEECH_LIMIT_MS = 60_000;
