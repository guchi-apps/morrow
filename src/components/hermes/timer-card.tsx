"use client";

import { Timer } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import type { NativeAlarmStatus } from "@/lib/alarm/core";
import { alarmStatus, cancelAlarm, isNativeAlarmShell, startTimer } from "@/lib/alarm/native";
import {
  TIMER_TARGET_ERRORS,
  resolveTimerTarget,
  timerLengthLabel,
  timerUnavailableText,
  type TimerCardRequest,
} from "@/lib/timer/core";
import { markStartedTimer, startedTimerOf, unmarkStartedTimer } from "@/lib/timer/started";

/**
 * タイマーカード（#1674）。iOSアプリ（iOS 26以降）の殻がAlarmKitのタイマーを開始する。
 * アラームと違い、鳴らすのは絶対時刻ではなく**押した時点から指定秒後**（秒数はカードを出した時点で決める）。
 * 表示のたびに実行中のタイマーを殻から読み直し、一覧と取り消しを出す。秒数はMorrowのどこにも保存しない。
 * 開始した印（カードのid→タイマーのid）だけは端末に覚え、カードが作り直されても二重に開始させない（#1681）。
 * アラームと同じ許可（AlarmKit）を使う。
 */

/** どれかのカードで開始・取り消ししたら、ほかのカードも読み直す。取り消しは `detail` にタイマーのidを載せる。 */
const TIMER_CHANGED_EVENT = "morrow:timer-changed";

/** 実行中の一覧がある間、鳴り終えた分を外すために読み直す間隔。 */
const POLL_MS = 2000;

const BUTTON = "min-h-11 rounded-xl px-4 py-1.5 text-sm disabled:opacity-50";
const DENIED_TEXT = "タイマーが許可されていません。iPhoneの設定 → Morrow → アラームで許可してください。";

type Load = { state: "loading" } | { state: "ready"; status: NativeAlarmStatus };

export function TimerCard({ request }: { request: TimerCardRequest }) {
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "info" | "error"; text: string; timerId?: string } | null>(null);
  /** このカードから開始したタイマー。鳴り終えた後もボタンは出し直さない。 */
  const [startedId, setStartedId] = useState<string | null>(() => startedTimerOf(request.cardId));

  const refresh = useCallback(async () => {
    const status = await alarmStatus();
    setLoad({ state: "ready", status });
    // 作り直される前のカードで開始した回を拾う
    const marked = startedTimerOf(request.cardId);
    if (marked) setStartedId(marked);
  }, [request.cardId]);

  useEffect(() => {
    void Promise.resolve().then(refresh);
    const onChanged = (event: Event) => {
      // 取り消されたタイマーがこのカードの開始分なら、開始済みの表示を戻す（#1685）
      const cancelled = (event as CustomEvent<string | null>).detail;
      if (cancelled) {
        setStartedId((current) => (current === cancelled ? null : current));
        setMessage((current) => (current?.timerId === cancelled ? null : current));
      }
      void refresh();
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    window.addEventListener(TIMER_CHANGED_EVENT, onChanged);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener(TIMER_CHANGED_EVENT, onChanged);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh]);

  const status = load.state === "ready" ? load.status : null;
  const target = resolveTimerTarget(request);
  const inApp = typeof navigator !== "undefined" && /MorrowIOS\//.test(navigator.userAgent);
  // 古いアプリは `available: true` のままタイマーの口を持たない（`timers` を返さない）
  const supported = status?.timersSupported ?? false;
  // 一覧は殻が返すものだけ（鳴り終えた・止めたタイマーは外れる）
  const rows = status?.timers ?? [];
  const hasRows = rows.length > 0;

  useEffect(() => {
    if (!hasRows) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void refresh();
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [hasRows, refresh]);

  async function start() {
    if (!target.ok || busy) return;
    setBusy(true);
    setMessage(null);
    const result = await startTimer(target.seconds, target.label);
    if (result.status !== "scheduled") {
      const text =
        result.status === "denied"
          ? DENIED_TEXT
          : result.status === "unavailable"
            ? timerUnavailableText(isNativeAlarmShell(), inApp)
            : "タイマーを開始できませんでした。時計アプリで確かめてください。";
      setMessage({ tone: "error", text });
      setBusy(false);
      return;
    }
    markStartedTimer(request.cardId, result.id);
    setStartedId(result.id);
    setMessage({ tone: "info", text: `${timerLengthLabel(target.seconds)}のタイマーを開始しました。`, timerId: result.id });
    window.dispatchEvent(new Event(TIMER_CHANGED_EVENT));
    await refresh();
    setBusy(false);
  }

  async function cancel(id: string) {
    if (busy) return;
    setBusy(true);
    setMessage(null);
    const ok = await cancelAlarm(id);
    if (ok) {
      unmarkStartedTimer(id);
      window.dispatchEvent(new CustomEvent(TIMER_CHANGED_EVENT, { detail: id }));
      setMessage({ tone: "info", text: "タイマーを取り消しました。" });
      await refresh();
    } else {
      setMessage({ tone: "error", text: "取り消せませんでした。" });
    }
    setBusy(false);
  }

  return (
    <section aria-label="タイマー" className="w-full max-w-[420px] self-start rounded-2xl border border-border bg-surface p-3.5 text-sm">
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 font-semibold">
          <Timer aria-hidden className="size-4" />
          タイマー
        </span>
        {startedId ? <span className="rounded-full bg-accent-surface px-2 py-px text-xs text-accent">開始済み</span> : null}
      </div>

      {target.ok ? (
        <div className="mt-2">
          <div className="text-xl font-bold">{timerLengthLabel(target.seconds)}</div>
          <div className="text-xs text-muted">{target.label}</div>
        </div>
      ) : request.seconds === null ? null : (
        <p className="mt-2 text-danger">{TIMER_TARGET_ERRORS[target.reason]}</p>
      )}

      {load.state === "loading" ? <p className="mt-2 text-muted">確認しています…</p> : null}

      {status && !status.available ? <p className="mt-2 text-xs text-muted">{timerUnavailableText(isNativeAlarmShell(), inApp)}</p> : null}
      {status?.available && !supported ? <p className="mt-2 text-xs text-muted">{timerUnavailableText(false, true)}</p> : null}

      {target.ok && status?.available && supported ? (
        <>
          {startedId ? null : (
            <button
              type="button"
              disabled={busy}
              className={`${BUTTON} mt-3 w-full bg-accent font-semibold text-on-accent`}
              onClick={() => void start()}
            >
              タイマーを開始
            </button>
          )}
          {status.authorization === "denied" ? <p className="mt-2 text-xs text-danger">{DENIED_TEXT}</p> : null}
        </>
      ) : null}

      {status?.available && supported && (rows.length > 0 || request.seconds === null) ? (
        <div className="mt-3">
          <p className="text-xs text-muted">実行中のタイマー</p>
          {rows.length === 0 ? <p className="mt-1 text-sm">ありません。</p> : null}
          <ul className="mt-1 divide-y divide-border">
            {rows.map((timer) => (
              <li key={timer.id} className="flex items-center justify-between gap-3 py-1.5">
                <span>{timerLengthLabel(timer.seconds)}</span>
                <button
                  type="button"
                  disabled={busy}
                  className={`${BUTTON} border border-border`}
                  onClick={() => void cancel(timer.id)}
                >
                  取り消す
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {status?.available && supported && target.ok ? (
        <p className="mt-2 text-xs text-muted">押した時点から数えます。画面を閉じても鳴ります。</p>
      ) : null}

      {message ? (
        <p role="status" className={`mt-2 text-xs ${message.tone === "error" ? "text-danger" : "text-muted"}`}>
          {message.text}
        </p>
      ) : null}
    </section>
  );
}
