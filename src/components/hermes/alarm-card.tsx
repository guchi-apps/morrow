"use client";

import { AlarmClock } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import {
  ALARM_TARGET_ERRORS,
  alarmWhenLabel,
  existingAlarmAt,
  resolveAlarmTarget,
  type AlarmCardRequest,
  type NativeAlarmStatus,
} from "@/lib/alarm/core";
import { alarmStatus, cancelAlarm, isNativeAlarmShell, scheduleAlarm } from "@/lib/alarm/native";

/**
 * アラームカード（#1646）。iOSアプリ（iOS 26以降）の殻がAlarmKitで1回限りのアラームを予約する。
 * 鳴らす時刻はカードを出した時点で決め、押したときだけ予約する。状態はこのカードのメモリだけで、時刻はどこにも保存しない。
 * iPhoneの睡眠モードの起床時刻そのものは変えられない（公開APIが無い）ので、Morrowのアラームが別に鳴る。
 */

const BUTTON = "min-h-11 rounded-xl px-4 py-1.5 text-sm disabled:opacity-50";

type Load = { state: "loading" } | { state: "ready"; status: NativeAlarmStatus };

export function AlarmCard({ request }: { request: AlarmCardRequest }) {
  // 「明日」の解決がカードを出し直すたびに変わらないよう、時刻は最初に1回だけ決める
  const [created] = useState(() => Date.now());
  const [target] = useState(() => resolveAlarmTarget(request, created));
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "info" | "error"; text: string } | null>(null);

  const refresh = useCallback(async () => {
    const status = await alarmStatus();
    setLoad({ state: "ready", status });
  }, []);

  useEffect(() => {
    void Promise.resolve().then(refresh);
    const onVisible = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [refresh]);

  const status = load.state === "ready" ? load.status : null;
  const scheduled = target.ok && status ? existingAlarmAt(status.alarms, target.at) : null;

  async function schedule() {
    if (!target.ok) return;
    setBusy(true);
    setMessage(null);
    if (target.at <= Date.now()) {
      setMessage({ tone: "error", text: ALARM_TARGET_ERRORS.past });
      setBusy(false);
      return;
    }
    const result = await scheduleAlarm(target.at, target.label);
    if (result.status === "scheduled") setMessage({ tone: "info", text: "アラームを設定しました。" });
    else if (result.status === "denied") setMessage({ tone: "error", text: "アラームが許可されていません。iPhoneの設定 → Morrow → アラームで許可してください。" });
    else if (result.status === "unavailable") setMessage({ tone: "error", text: "この端末ではアラームを設定できません（iOS 26以降のiPhoneアプリが必要です）。" });
    else setMessage({ tone: "error", text: "アラームを設定できませんでした。時計アプリで確かめてください。" });
    await refresh();
    setBusy(false);
  }

  async function cancel(id: string) {
    setBusy(true);
    setMessage(null);
    const ok = await cancelAlarm(id);
    setMessage(ok ? { tone: "info", text: "アラームを取り消しました。" } : { tone: "error", text: "取り消せませんでした。" });
    await refresh();
    setBusy(false);
  }

  return (
    <section aria-label="アラーム" className="w-full max-w-[420px] self-start rounded-2xl border border-border bg-surface p-3.5 text-sm">
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 font-semibold">
          <AlarmClock aria-hidden className="size-4" />
          アラーム
        </span>
        {scheduled ? <span className="rounded-full bg-accent-surface px-2 py-px text-xs text-accent">設定済み</span> : null}
      </div>

      {target.ok ? (
        <div className="mt-2">
          <div className="text-xl font-bold">{alarmWhenLabel(target.at, created)}</div>
          <div className="text-xs text-muted">{target.label}</div>
        </div>
      ) : (
        <p className="mt-2 text-danger">{ALARM_TARGET_ERRORS[target.reason]}</p>
      )}

      {target.ok && load.state === "loading" ? <p className="mt-2 text-muted">確認しています…</p> : null}

      {target.ok && status && !status.available ? (
        <p className="mt-2 text-xs text-muted">
          {isNativeAlarmShell()
            ? "このiPhoneではアラームを設定できません（iOS 26以降が必要です）。"
            : "アラームはiPhoneアプリ（iOS 26以降）でだけ設定できます。"}
        </p>
      ) : null}

      {target.ok && status?.available ? (
        scheduled ? (
          <button type="button" disabled={busy} className={`${BUTTON} mt-3 w-full border border-border`} onClick={() => void cancel(scheduled.id)}>
            取り消す
          </button>
        ) : (
          <>
            <button type="button" disabled={busy} className={`${BUTTON} mt-3 w-full bg-accent font-semibold text-on-accent`} onClick={() => void schedule()}>
              アラームを設定
            </button>
            {status.authorization === "denied" ? (
              <p className="mt-2 text-xs text-danger">アラームが許可されていません。iPhoneの設定 → Morrow → アラームで許可してください。</p>
            ) : null}
          </>
        )
      ) : null}

      {target.ok && status?.available ? (
        <p className="mt-2 text-xs text-muted">睡眠モードの起床時刻は変わりません。Morrowのアラームが別に鳴ります。</p>
      ) : null}

      {message ? (
        <p role="status" className={`mt-2 text-xs ${message.tone === "error" ? "text-danger" : "text-muted"}`}>
          {message.text}
        </p>
      ) : null}
    </section>
  );
}
