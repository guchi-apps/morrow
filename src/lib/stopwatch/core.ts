/**
 * チャットのストップウォッチカード（#1846）のうち、ブラウザに触れない部分。`test/stopwatch-card.test.ts` が固定する。
 * タイマーカードと同じく、Hermesは `morrow_propose_action` の `tool: "show_stopwatch_card"` でカードを呼ぶだけ。
 * 計るのは画面で、**確認待ちの提案ではない**。
 */

export const STOPWATCH_CARD_TOOL = "show_stopwatch_card";

export type StopwatchCardRequest = {
  /** `start` は計り始める頼み、`show` は今の計測を見る・止める頼み。 */
  action: "start" | "show";
  /** カードを見分けるid（中継が付ける）。 */
  cardId?: string;
  /** その発言を送った時刻（送った端末の時計。#1846）。 */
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

/** ストリームの `tool.start` がストップウォッチカードの呼び出しなら読む。それ以外は null。 */
export function parseStopwatchCardEvent(name: unknown, rawArgs: unknown): StopwatchCardRequest | null {
  if (typeof name !== "string" || !/(^|_)morrow_propose_action$/.test(name)) return null;
  const top = asRecord(rawArgs);
  if (!top || top.tool !== STOPWATCH_CARD_TOOL) return null;
  return { action: asRecord(top.args)?.action === "show" ? "show" : "start" };
}

/** 端末の計測（1本だけ）。`runningSince` があれば計測中で、経過は `elapsedMs` に足していく。 */
export type Stopwatch = { elapsedMs: number; runningSince: number | null };

export function startStopwatch(at: number): Stopwatch {
  return { elapsedMs: 0, runningSince: at };
}

/**
 * 計り始める頼みで自動で始めるときの判定。端末の計測は1本だけなので、残っている計測（計測中・停止中）は
 * 上書きせず、何が残っているかを返す（置き換えるのは利用者が「計り直す」を押したときだけ。#1851）。
 */
export function keptStopwatch(current: Stopwatch | null): "running" | "stopped" | null {
  if (!current) return null;
  return current.runningSince === null ? "stopped" : "running";
}

export function elapsedOf(watch: Stopwatch, now: number): number {
  return watch.elapsedMs + (watch.runningSince === null ? 0 : Math.max(0, now - watch.runningSince));
}

export function stopStopwatch(watch: Stopwatch, now: number): Stopwatch {
  return { elapsedMs: elapsedOf(watch, now), runningSince: null };
}

export function resumeStopwatch(watch: Stopwatch, now: number): Stopwatch {
  return watch.runningSince === null ? { elapsedMs: watch.elapsedMs, runningSince: now } : watch;
}

export function readStopwatch(text: string | null): Stopwatch | null {
  const value = asRecord(text ?? "");
  if (!value) return null;
  const { elapsedMs, runningSince } = value;
  if (typeof elapsedMs !== "number" || !(elapsedMs >= 0)) return null;
  if (runningSince !== null && typeof runningSince !== "number") return null;
  return { elapsedMs, runningSince };
}

/** 「0:05.3」「2:47.0」「1:02:03.4」。 */
export function stopwatchLabel(ms: number): string {
  const tenths = Math.floor(Math.max(0, ms) / 100);
  const seconds = Math.floor(tenths / 10);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = `${String(seconds % 60).padStart(2, "0")}.${tenths % 10}`;
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, "0")}:${rest}` : `${minutes}:${rest}`;
}
