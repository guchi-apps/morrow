"use client";

import { Clock } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import {
  elapsedOf,
  keptStopwatch,
  readStopwatch,
  resumeStopwatch,
  startStopwatch,
  stopStopwatch,
  stopwatchLabel,
  type Stopwatch,
  type StopwatchCardRequest,
} from "@/lib/stopwatch/core";
import { canAutoStart, markCardHandled, wasCardHandled } from "@/lib/timer/spoken";

/**
 * ストップウォッチカード（#1846）。計り始める頼みは、発言を送った時刻を起点に自動で始める。
 * 計測は端末に1本だけで、`localStorage` に持つ（画面を読み直しても続く。サーバーへは送らない）。
 * 計測中・停止中の計測が残っているときは上書きせず、「計り直す」を押したときだけ始め直す。
 */

const STOPWATCH_KEY = "morrow:stopwatch";
const STOPWATCH_CHANGED_EVENT = "morrow:stopwatch-changed";
const TICK_MS = 100;
const BUTTON = "min-h-11 rounded-xl px-4 py-1.5 text-sm";

/** 保存できない環境（プライベートウインドウなど）の控え。 */
let memory: string | null = null;

function load(): Stopwatch | null {
  try {
    return readStopwatch(window.localStorage.getItem(STOPWATCH_KEY) ?? memory);
  } catch {
    return readStopwatch(memory);
  }
}

function save(watch: Stopwatch | null): void {
  memory = watch ? JSON.stringify(watch) : null;
  try {
    if (memory) window.localStorage.setItem(STOPWATCH_KEY, memory);
    else window.localStorage.removeItem(STOPWATCH_KEY);
  } catch {
    // 保存できなくてもメモリには残る
  }
  window.dispatchEvent(new Event(STOPWATCH_CHANGED_EVENT));
}

export function StopwatchCard({ request }: { request: StopwatchCardRequest }) {
  const [watch, setWatch] = useState<Stopwatch | null>(null);
  const [now, setNow] = useState(() => Date.now());
  /** このカードの自動開始を、残っていた計測があるために見送った。 */
  const [skipped, setSkipped] = useState(false);

  const refresh = useCallback(() => {
    setNow(Date.now());
    setWatch(load());
  }, []);

  useEffect(() => {
    void Promise.resolve().then(() => {
      if (request.action === "start" && canAutoStart(request)) {
        markCardHandled(request.cardId);
        if (keptStopwatch(load())) setSkipped(true);
        else save(startStopwatch(request.spokenAt));
      }
      refresh();
    });
    window.addEventListener(STOPWATCH_CHANGED_EVENT, refresh);
    return () => window.removeEventListener(STOPWATCH_CHANGED_EVENT, refresh);
  }, [request, refresh]);

  const running = watch?.runningSince != null;

  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => setNow(Date.now()), TICK_MS);
    return () => window.clearInterval(timer);
  }, [running]);

  function change(next: Stopwatch | null) {
    setSkipped(false);
    save(next);
  }

  /** 開始ボタン。このカードでまだ始めていなければ、発言を送った時刻から数える。 */
  function start() {
    const unused = request.action === "start" && request.cardId !== undefined && !wasCardHandled(request.cardId);
    if (request.cardId) markCardHandled(request.cardId);
    change(startStopwatch(unused && request.spokenAt !== undefined ? Math.min(request.spokenAt, Date.now()) : Date.now()));
  }

  return (
    <section aria-label="ストップウォッチ" className="w-full max-w-[420px] self-start rounded-2xl border border-border bg-surface p-3.5 text-sm">
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 font-semibold">
          <Clock aria-hidden className="size-4" />
          ストップウォッチ
        </span>
        {watch ? (
          <span className={`rounded-full px-2 py-px text-xs ${running ? "bg-accent-surface text-accent" : "bg-border text-muted"}`}>
            {running ? "計測中" : "停止中"}
          </span>
        ) : null}
      </div>

      <div role="timer" className={`mt-2 text-5xl font-bold tabular-nums ${running ? "" : "text-muted"}`}>
        {stopwatchLabel(watch ? elapsedOf(watch, now) : 0)}
      </div>

      <div className="mt-3 flex gap-2">
        {running && watch ? (
          <button type="button" className={`${BUTTON} flex-1 border border-border`} onClick={() => change(stopStopwatch(watch, Date.now()))}>
            停止
          </button>
        ) : watch ? (
          <>
            <button type="button" className={`${BUTTON} flex-1 bg-accent font-semibold text-on-accent`} onClick={() => change(resumeStopwatch(watch, Date.now()))}>
              再開
            </button>
            <button type="button" className={`${BUTTON} flex-1 border border-border`} onClick={() => change(null)}>
              リセット
            </button>
          </>
        ) : (
          <button type="button" className={`${BUTTON} flex-1 bg-accent font-semibold text-on-accent`} onClick={start}>
            開始
          </button>
        )}
      </div>

      {skipped && watch ? (
        <div className="mt-2">
          <p role="status" className="text-xs text-muted">
            {running ? "すでに計測中のため、そのまま続けています。" : "停止中の計測があるため、そのまま残しています。"}
          </p>
          <button
            type="button"
            className={`${BUTTON} mt-1 border border-border`}
            onClick={() => change(startStopwatch(request.spokenAt ?? Date.now()))}
          >
            今回の発言から計り直す
          </button>
        </div>
      ) : null}
    </section>
  );
}
