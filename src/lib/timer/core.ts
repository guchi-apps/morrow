/**
 * チャットのタイマーカード（#1674）のうち、DB・ネットワーク・ブラウザに触れない部分。`test/timer-card.test.ts` が固定する。
 * クライアントのカードからもimportするので、Prisma・AIDEの呼び出しを持ち込まない。
 *
 * アラームカード（#1646）と同じ形で、Hermesは `morrow_propose_action` の `tool: "show_timer_card"` でカードを呼ぶだけで、
 * 開始はiOSアプリの殻がAlarmKit（iOS 26以降）のタイマーで行う。送った端末で許可済みならカードが届くと自動で始め
 * （#1846。`spoken.ts`）、それ以外は利用者がボタンを押したとき。どちらも鳴らすのは**発言を送った時刻から指定秒後**。
 * 秒数・ラベルはどこにも保存しない。
 * **確認待ちの提案ではない**（保存・通知・件数のどれにも入れない）。
 */

export const TIMER_CARD_TOOL = "show_timer_card";

/** 端末で開始できるタイマーの秒数の範囲（殻の `AlarmProvider.swift` と同じ）。 */
export const TIMER_MIN_SECONDS = 1;
export const TIMER_MAX_SECONDS = 24 * 60 * 60;

const LABEL_LIMIT = 40;

/**
 * Hermesが添える手掛かり。`seconds` は計る長さの秒数（整数）。起点は `spokenAt`。
 * `seconds` が null は指定なし（「タイマーを見せて」。実行中のタイマーの一覧だけを出す）。
 * 読めない・範囲外の秒数は `seconds: 0` と `error` で持つ（近い値に丸めない）。
 */
export type TimerCardRequest = {
  seconds: number | null;
  label: string | null;
  error: "unreadable" | "too_long" | null;
  /** カードを見分けるid（中継が付ける。画面が作り直されても開始済みを引けるように。#1681）。 */
  cardId?: string;
  /** その発言を送った時刻（送った端末の時計。#1846）。無ければ押した時点から数える。 */
  spokenAt?: number;
};

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function readLabel(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const flat = value.replace(/[\u0000-\u001f\u007f\s]+/g, " ").trim();
  return flat === "" ? null : flat.slice(0, LABEL_LIMIT);
}

/**
 * 秒数を読む。数値の整数か、数字だけの文字列を受ける。
 * 空は「指定なし」（一覧だけ）、読めない・1秒未満は `unreadable`、24時間超は `too_long`。
 */
function readSeconds(value: unknown): Pick<TimerCardRequest, "seconds" | "error"> {
  if (value === undefined || value === null) return { seconds: null, error: null };
  if (typeof value === "string" && value.trim() === "") return { seconds: null, error: null };
  const text = typeof value === "number" ? String(value) : typeof value === "string" ? value.trim() : null;
  if (text === null || !/^\d+$/.test(text)) return { seconds: 0, error: "unreadable" };
  const seconds = Number(text);
  if (!Number.isSafeInteger(seconds) || seconds < TIMER_MIN_SECONDS) return { seconds: 0, error: "unreadable" };
  if (seconds > TIMER_MAX_SECONDS) return { seconds: 0, error: "too_long" };
  return { seconds, error: null };
}

/**
 * ストリームの `tool.start` がタイマーカードの呼び出しなら読む。それ以外（ふつうの提案を含む）は null。
 * 秒数が読めない呼び出しもカードにする（理由を出す）——nullを返すと確認待ちの提案として保存しに行き、
 * 知らない道具として断られるだけになるため。秒数が無い呼び出しは、実行中のタイマーの一覧だけのカードにする。
 */
export function parseTimerCardEvent(name: unknown, rawArgs: unknown): TimerCardRequest | null {
  if (typeof name !== "string" || !/(^|_)morrow_propose_action$/.test(name)) return null;
  const top = asRecord(rawArgs);
  if (!top || top.tool !== TIMER_CARD_TOOL) return null;
  const args = asRecord(top.args) ?? {};
  return { ...readSeconds(args.seconds), label: readLabel(args.label) };
}

export type TimerTarget =
  | { ok: true; seconds: number; label: string }
  | { ok: false; reason: "no_seconds" | "unreadable" | "too_long" };

/** カードの表示と開始の判定。`no_seconds` は一覧だけのカードにする（エラーとしては出さない）。 */
export function resolveTimerTarget(request: TimerCardRequest): TimerTarget {
  if (request.seconds === null) return { ok: false, reason: "no_seconds" };
  if (request.error === "too_long") return { ok: false, reason: "too_long" };
  if (request.error || request.seconds < TIMER_MIN_SECONDS || request.seconds > TIMER_MAX_SECONDS) {
    return { ok: false, reason: "unreadable" };
  }
  return { ok: true, seconds: request.seconds, label: request.label ?? "タイマー" };
}

export const TIMER_TARGET_ERRORS: Record<Exclude<TimerTarget, { ok: true }>["reason"], string> = {
  no_seconds: "秒数がありません。「3分のタイマー」のように時間を添えて頼み直してください。",
  unreadable: "秒数を読み取れませんでした。「3分のタイマー」のように時間を添えて頼み直してください。",
  too_long: "24時間より長いタイマーはここからは開始できません。",
};

/** 「45秒」「3分」「1分30秒」「1時間1分1秒」の形にする。 */
export function timerLengthLabel(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const rest = safe % 60;
  const parts: string[] = [];
  if (hours > 0) parts.push(`${hours}時間`);
  if (minutes > 0) parts.push(`${minutes}分`);
  if (rest > 0 || parts.length === 0) parts.push(`${rest}秒`);
  return parts.join("");
}

/**
 * 端末へ予約する秒数。発言を送った時刻＋指定の長さに鳴るように、経った分を引く（#1846）。
 * null は指定の時間をもう過ぎている。送った時刻が無ければ指定の長さのまま。
 */
export function secondsFromSpoken(seconds: number, spokenAt: number | undefined, now = Date.now()): number | null {
  if (spokenAt === undefined) return seconds;
  const left = (spokenAt + seconds * 1000 - now) / 1000;
  return left <= 0 ? null : Math.min(seconds, Math.max(TIMER_MIN_SECONDS, Math.round(left)));
}

/** 鳴るまでの残り秒（切り上げ。過ぎていれば0）。`endsAt` はエポックミリ秒（#1692）。 */
export function timerRemainingSeconds(endsAt: number, now: number): number {
  return Math.max(0, Math.ceil((endsAt - now) / 1000));
}

/** 数え下げの表示。「0:05」「2:47」「1:02:03」。 */
export function timerClockLabel(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const rest = String(safe % 60).padStart(2, "0");
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, "0")}:${rest}` : `${minutes}:${rest}`;
}

/** 残りの割合（0〜1）。進み具合の帯の長さ。 */
export function timerRemainingRatio(endsAt: number, seconds: number, now: number): number {
  return seconds > 0 ? Math.min(1, Math.max(0, (endsAt - now) / 1000 / seconds)) : 0;
}

/**
 * タイマーを使えないときの説明。iPhoneアプリの中なのに口が無いのは、Webの反映より古いアプリ（#1674より前の版）。
 * `hasHandler` は殻の口があるか、`inApp` はUAに `MorrowIOS/` があるか。
 */
export function timerUnavailableText(hasHandler: boolean, inApp: boolean): string {
  if (hasHandler) return "このiPhoneではタイマーを使えません（iOS 26以降が必要です）。";
  if (inApp) return "タイマーには新しい版のMorrowアプリが必要です。TestFlightからアプリを更新してください。";
  return "タイマーはiPhoneアプリ（iOS 26以降）でだけ使えます。";
}
