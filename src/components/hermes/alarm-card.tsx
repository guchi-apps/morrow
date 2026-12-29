"use client";

import { AlarmClock } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import { Explain } from "@/components/ui/explain";
import {
  ALARM_TARGET_ERRORS,
  alarmAfterLabel,
  alarmClockLabel,
  alarmReplaceLabel,
  alarmUnavailableText,
  alarmWhenLabel,
  existingAlarmAt,
  resolveAlarmTarget,
  WATCH_STALE_TEXT,
  watchAlarmState,
  watchAlarmStateText,
  watchHasStaleArmed,
  type AlarmCardRequest,
  type NativeAlarmStatus,
} from "@/lib/alarm/core";
import { alarmStatus, cancelAlarm, isNativeAlarmShell, scheduleAlarm } from "@/lib/alarm/native";
import { markScheduledAlarm, scheduledAlarmOf, unmarkScheduledAlarm, type ScheduledMark } from "@/lib/alarm/scheduled";

/**
 * アラームカード（#1646）。iOSアプリ（iOS 26以降）の殻がAlarmKitで1回限りのアラームを予約する。
 * 鳴らす時刻はカードを出した時点で決め、押したときだけ予約する。表示のたびに予約中のMorrowのアラームを殻から読み直し、
 * 一覧と取り消しを出す（カードが消えても「アラームを見せて」で時刻なしのカードを出せば取り消せる）。
 * 状態はこのカードのメモリと端末（AlarmKit）だけで、時刻はMorrowのどこにも保存しない。
 * Apple Watch向けの長さ指定（#1755）は押した時点から数える。時刻で見分けられないので、予約した印（カードのid→予約）を
 * 端末に覚え、二重に予約させない。ほかの予約は置き換えず、追加だけにする。
 * iPhoneの睡眠モードの起床時刻そのものは変えられない（公開APIが無い）ので、Morrowのアラームが別に鳴る。
 */

/** どれかのカードで予約・取り消ししたら、ほかのカードも読み直す。 */
const ALARM_CHANGED_EVENT = "morrow:alarm-changed";

const BUTTON = "min-h-11 rounded-xl px-4 py-1.5 text-sm disabled:opacity-50";
const WATCH_DENIED_TEXT = "通知が許可されていません。iPhoneの設定 → 通知 → Morrowで許可してください。";
const DENIED_TEXT = "アラームが許可されていません。iPhoneの設定 → Morrow → アラームで許可してください。";

const TOO_SHORT_TEXT = "時間が短すぎて、通知できなかった可能性があります。";

/** 押した時点の判定。コンポーネント内に `Date.now()` を書くと、React Compilerのlintが描画中の呼び出しと誤って見なすため外に置く。 */
const hasPassed = (at: number) => at <= Date.now();

type Load = { state: "loading" } | { state: "ready"; status: NativeAlarmStatus };

export function AlarmCard({ request }: { request: AlarmCardRequest }) {
  // 「明日」の解決がカードを出し直すたびに変わらないよう、時刻は最初に1回だけ決める
  const [created] = useState(() => Date.now());
  const [target] = useState(() => resolveAlarmTarget(request, created));
  const relative = request.seconds !== undefined;
  const listOnly = request.time === null && !relative;
  const [mark, setMark] = useState<ScheduledMark | null>(() => scheduledAlarmOf(request.cardId));
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [now, setNow] = useState(created);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "info" | "error"; text: string } | null>(null);

  const refresh = useCallback(async () => {
    const status = await alarmStatus(request.target);
    setNow(Date.now());
    setLoad({ state: "ready", status });
    // 時刻の前に一覧から消えた予約（ほかのカードやWatchでの取り消し）は、印を外して設定し直せるようにする
    const marked = scheduledAlarmOf(request.cardId);
    if (marked && status.available && marked.at > Date.now() && !status.alarms.some((alarm) => alarm.id === marked.id)) {
      unmarkScheduledAlarm(marked.id);
      setMark(null);
    } else {
      setMark(marked);
    }
  }, [request.target, request.cardId]);

  useEffect(() => {
    void Promise.resolve().then(refresh);
    const onChanged = () => void refresh();
    const onVisible = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    window.addEventListener(ALARM_CHANGED_EVENT, onChanged);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener(ALARM_CHANGED_EVENT, onChanged);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh]);

  const status = load.state === "ready" ? load.status : null;
  const scheduled = !target.ok || !status
    ? null
    : relative
      ? (status.alarms.find((alarm) => alarm.id === mark?.id) ?? null)
      : existingAlarmAt(status.alarms, target.at);
  const finished = relative && mark !== null && !scheduled && mark.at <= now;
  const others = (status?.alarms ?? []).filter((alarm) => alarm.id !== scheduled?.id).sort((a, b) => a.at - b.at);

  // 予約した時刻を過ぎたら読み直して「終了」にする
  const pendingAt = scheduled && relative ? scheduled.at : null;
  useEffect(() => {
    if (pendingAt === null) return;
    const timer = window.setTimeout(() => void refresh(), Math.max(0, pendingAt - Date.now()) + 1000);
    return () => window.clearTimeout(timer);
  }, [pendingAt, refresh]);

  async function finish(text: { tone: "info" | "error"; text: string }) {
    setMessage(text);
    window.dispatchEvent(new Event(ALARM_CHANGED_EVENT));
    await refresh();
    setBusy(false);
  }

  /** `replace` は、ほかの予約中のアラームを取り消してから設定する（「やっぱり7時」で8時を残さない）。 */
  async function schedule(replace: boolean) {
    if (!target.ok) return;
    setBusy(true);
    setMessage(null);
    if (!relative && hasPassed(target.at)) return finish({ tone: "error", text: ALARM_TARGET_ERRORS.past });
    let at = relative ? fromNow(request) : target.at;
    let result = await scheduleAlarm(at, target.label, request.target);
    // 初回は許可を聞いている間に時間が進むので、長さ指定は許可された時点から数え直して予約し直す
    if (relative && result.status === "scheduled" && status?.authorization === "notDetermined") {
      await cancelAlarm(result.id, request.target);
      at = fromNow(request);
      result = await scheduleAlarm(at, target.label, request.target);
    }
    if (result.status !== "scheduled") {
      const text =
        result.status === "denied"
          ? (request.target === "watch" ? WATCH_DENIED_TEXT : DENIED_TEXT)
          : result.status === "unavailable"
            ? alarmUnavailableText(isNativeAlarmShell(), /MorrowIOS\//.test(navigator.userAgent))
            : request.target === "watch" ? "通知を設定できませんでした。通知の設定を確認してください。" : "アラームを設定できませんでした。時計アプリやロック画面で確かめてください。";
      return finish({ tone: "error", text });
    }
    if (relative) {
      markScheduledAlarm(request.cardId, { id: result.id, at });
      setMark({ id: result.id, at });
    }
    // 殻が予約する前に時刻を過ぎると、成功が返っても鳴らない（数秒の指定）
    if (relative && hasPassed(at)) return finish({ tone: "error", text: TOO_SHORT_TEXT });
    // 新しい方を設定できてから古い方を消す（失敗して何も鳴らない状態を作らない）
    const failed = replace ? (await Promise.all(others.map((alarm) => cancelAlarm(alarm.id, request.target)))).filter((ok) => !ok).length : 0;
    return finish(
      failed > 0
        ? { tone: "error", text: `${request.target === "watch" ? "通知" : "アラーム"}を設定しました。ほかの${failed}件は取り消せませんでした。` }
        : { tone: "info", text: replace ? "予約を置き換えました。" : (request.target === "watch" ? "通知を設定しました。" : "アラームを設定しました。") },
    );
  }

  async function cancel(id: string) {
    setBusy(true);
    setMessage(null);
    const ok = await cancelAlarm(id, request.target);
    if (ok) {
      unmarkScheduledAlarm(id);
      setMark((current) => (current?.id === id ? null : current));
    }
    return finish(ok ? { tone: "info", text: request.target === "watch" ? "通知を取り消しました。" : "アラームを取り消しました。" } : { tone: "error", text: "取り消せませんでした。" });
  }

  const watch = request.target === "watch";
  const unavailable = status && !status.available;
  // 2件以上をまとめて消す置き換えは強調せず、残す方（追加する）を強調する
  const replaceClass = others.length > 1 ? "border border-border" : "bg-accent font-semibold text-on-accent";
  const addClass = others.length > 1 ? "bg-accent font-semibold text-on-accent" : "border border-border";
  const replaceLabel = others.length > 0 ? alarmReplaceLabel(others.length, others[0].at, now) : "";

  return (
    <section aria-label="アラーム" className="w-full max-w-[420px] self-start rounded-2xl border border-border bg-surface p-3.5 text-sm">
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 font-semibold">
          <AlarmClock aria-hidden className="size-4" />
          {watch ? "Apple Watchへの通知" : "アラーム"}
        </span>
        {scheduled ? <span className="rounded-full bg-accent-surface px-2 py-px text-xs text-accent">設定済み</span> : null}
        {finished ? <span className="rounded-full bg-border px-2 py-px text-xs text-muted">終了</span> : null}
      </div>

      {target.ok ? (
        <div className="mt-2">
          <div className={`text-xl font-bold ${finished ? "text-muted" : ""}`}>
            {request.seconds == null
              ? alarmWhenLabel(target.at, created)
              : mark && (scheduled || finished)
                ? alarmClockLabel(mark.at, now)
                : alarmAfterLabel(request.seconds)}
          </div>
          <div className="text-xs text-muted">
            {target.label}
            {finished ? "（時刻を過ぎました）" : relative && !scheduled ? "（押した時点から数えます）" : ""}
          </div>
        </div>
      ) : listOnly ? null : (
        <p className="mt-2 text-danger">{ALARM_TARGET_ERRORS[target.reason]}</p>
      )}

      {load.state === "loading" ? <p className="mt-2 text-muted">確認しています…</p> : null}

      {unavailable ? (
        <p className="mt-2 text-xs text-muted">{watch ? "Apple Watchへの通知には新しい版のiPhoneアプリが必要です。" : alarmUnavailableText(isNativeAlarmShell(), /MorrowIOS\//.test(navigator.userAgent))}</p>
      ) : null}

      {watch && scheduled && status ? <WatchStateNote text={watchAlarmStateText(watchAlarmState(status.watch, scheduled, now))} /> : null}

      {target.ok && status?.available && !finished ? (
        scheduled ? (
          <button type="button" disabled={busy} className={`${BUTTON} mt-3 w-full border border-border`} onClick={() => void cancel(scheduled.id)}>
            取り消す
          </button>
        ) : (
          <>
            {others.length > 0 && !relative ? (
              <div className="mt-3 flex gap-2">
                <button type="button" disabled={busy} className={`${BUTTON} flex-1 ${replaceClass}`} onClick={() => void schedule(true)}>
                  {replaceLabel}
                </button>
                <button type="button" disabled={busy} className={`${BUTTON} flex-1 ${addClass}`} onClick={() => void schedule(false)}>
                  追加する
                </button>
              </div>
            ) : (
              <button type="button" disabled={busy} className={`${BUTTON} mt-3 w-full bg-accent font-semibold text-on-accent`} onClick={() => void schedule(false)}>
                {watch ? "通知を設定" : "アラームを設定"}
              </button>
            )}
            {status.authorization === "denied" ? <p className="mt-2 text-xs text-danger">{watch ? WATCH_DENIED_TEXT : DENIED_TEXT}</p> : null}
          </>
        )
      ) : null}

      {status?.available && (others.length > 0 || listOnly) ? (
        <div className="mt-3">
          <p className="text-xs text-muted">{target.ok ? watch ? "ほかに予約中の通知" : "ほかに予約中のアラーム" : watch ? "予約中の通知" : "予約中のアラーム"}</p>
          {others.length === 0 ? <p className="mt-1 text-sm">ありません。</p> : null}
          <ul className="mt-1 divide-y divide-border">
            {others.map((alarm) => (
              <li key={alarm.id} className="flex items-center justify-between gap-3 py-1.5">
                <span>
                  {alarmWhenLabel(alarm.at, now)}
                  {watch && status.watch && watchAlarmState(status.watch, alarm, now) === "armed" ? (
                    <span className="ml-2 text-xs text-accent">Watchで振動</span>
                  ) : null}
                </span>
                <button type="button" disabled={busy} className={`${BUTTON} border border-border`} onClick={() => void cancel(alarm.id)}>
                  取り消す
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {status?.available && !finished ? (
        watch ? (
          <div className="mt-2 text-xs text-muted">
            <p>{status.watch?.installed ? "Watchに「振動の予約」の通知が出たらタップしてください。" : "iPhoneがロック中のときだけ、Apple Watchに通知が出ます。"}</p>
            <Explain label="鳴らないとき" className="mt-1">
              {status.watch?.installed
                ? relative
                  ? "通知が出なければWatchでMorrowを開くと、止めるまで振動します。開かない場合の通知は、iPhoneがロック中のときだけWatchに出ます。"
                  : "予約はWatchでMorrowが開いているときにしかできません。通知が出なければWatchでMorrowを開くと、近い1件を止めるまで続く振動で予約します。iPhoneの通常の通知も予備として届きます。"
                : "Apple Watchを装着してロック解除し、Morrowの通知転送を許可してください。振動だけにする場合はWatchの消音モードと触覚通知を確認してください。集中モードなどの設定で通知が届かないことがあります。"}
            </Explain>
          </div>
        ) : (
          <p className="mt-2 text-xs text-muted">睡眠モードの起床時刻は変わりません。Morrowのアラームが別に鳴ります。</p>
        )
      ) : null}

      {watch && status && watchHasStaleArmed(status.watch, status.alarms) ? <p className="mt-2 text-xs text-danger">{WATCH_STALE_TEXT}</p> : null}

      {message ? (
        <p role="status" className={`mt-2 text-xs ${message.tone === "error" ? "text-danger" : "text-muted"}`}>
          {message.text}
        </p>
      ) : null}
    </section>
  );
}

/** 長さ指定の予約時刻。押した時点から数える（描画中の呼び出しと見なされないよう、`hasPassed` と同じく外に置く）。 */
function fromNow(request: AlarmCardRequest): number {
  // 殻は秒より下を落として予約するので、切り上げて指定より早く（過去に）ならないようにする
  return Math.ceil(Date.now() / 1000 + (request.seconds ?? 0)) * 1000;
}

/** 予約したWatch向けの通知が、WatchのMorrowで振動として予約できているか（#1756）。 */
function WatchStateNote({ text }: { text: string | null }) {
  if (!text) return null;
  return <p className="mt-2 text-xs text-muted">{text}</p>;
}
