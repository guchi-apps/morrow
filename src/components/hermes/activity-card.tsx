"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { elapsedLabel, matchPreset, type ActivityCardRequest, type ActivityPreset, type ActivityStatus } from "@/lib/activity/core";

/**
 * 活動記録カード（#1466）。表示のたびにいまの状態を読み、開始・終了は押したときだけ送る。
 * 状態はこのカードのメモリだけで、画面を再読み込みするとカードは消える。
 */

/** どれかのカードで操作したら、ほかのカードも読み直す。 */
const ACTIVITY_CHANGED_EVENT = "morrow:activity-changed";

const BUTTON = "min-h-11 rounded-xl px-4 py-1.5 text-sm disabled:opacity-50";

type Load = { state: "loading" } | { state: "error"; message: string } | { state: "ready"; status: ActivityStatus };

export function ActivityCard({ request }: { request: ActivityCardRequest }) {
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "info" | "error"; text: string } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  /** 結果が分からなかった開始を押し直すときは、同じ冪等キーで送る。 */
  const keys = useRef(new Map<string, string>());

  const refresh = useCallback(async () => {
    try {
      const response = await fetch("/api/activity", { cache: "no-store" });
      const data = (await response.json().catch(() => null)) as (ActivityStatus & { error?: string }) | null;
      setNow(Date.now());
      if (response.ok && data) setLoad({ state: "ready", status: data });
      else setLoad({ state: "error", message: data?.error ?? "活動記録を取得できませんでした。" });
    } catch {
      setLoad({ state: "error", message: "通信できませんでした。" });
    }
  }, []);

  useEffect(() => {
    // 初回の読み込み（stateの更新は取得の後）
    void Promise.resolve().then(refresh);
    const onChanged = () => void refresh();
    const onVisible = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    window.addEventListener(ACTIVITY_CHANGED_EVENT, onChanged);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener(ACTIVITY_CHANGED_EVENT, onChanged);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh]);

  async function send(body: Record<string, unknown>, keyId?: string) {
    setBusy(true);
    setMessage(null);
    try {
      const response = await fetch("/api/activity", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const data = (await response.json().catch(() => null)) as { message?: string; error?: string; unknown?: boolean } | null;
      if (keyId && data && !data.unknown) keys.current.delete(keyId);
      setMessage(response.ok ? { tone: "info", text: data?.message ?? "操作しました。" } : { tone: "error", text: data?.error ?? "操作できませんでした。" });
    } catch {
      setMessage({ tone: "error", text: "通信できませんでした。いまの記録を確かめてください。" });
    } finally {
      window.dispatchEvent(new Event(ACTIVITY_CHANGED_EVENT));
      setBusy(false);
    }
  }

  const status = load.state === "ready" ? load.status : null;
  const running = status?.running ?? null;
  const expected = running ? { title: running.title, startedAt: running.startedAt } : null;
  const suggested = status && request.action === "start" ? matchPreset(request.suggest, status.presets) : null;
  // すでに記録中の項目は、開始のボタンに出さない
  const startable = status ? status.presets.filter((preset) => preset.name !== running?.title) : [];
  const primary = startable.find((preset) => preset.id === suggested?.id) ?? null;
  const others = startable.filter((preset) => preset.id !== primary?.id);
  const elapsed = running ? elapsedLabel(running.startedAt, now) : null;

  function start(preset: ActivityPreset) {
    const keyId = `${preset.id} ${expected?.startedAt ?? ""}`;
    const key = keys.current.get(keyId) ?? crypto.randomUUID();
    keys.current.set(keyId, key);
    void send({ action: "start", presetId: preset.id, expected, key }, keyId);
  }

  return (
    <section aria-label="活動記録" className="w-full max-w-[420px] self-start rounded-2xl border border-border bg-surface p-3.5 text-sm">
      <div className="flex items-center justify-between gap-2">
        <span className="font-semibold">活動記録</span>
        {running ? (
          <span className="rounded-full bg-accent-surface px-2 py-px text-xs text-accent">記録中</span>
        ) : status ? (
          <span className="text-xs text-muted">記録していません</span>
        ) : null}
      </div>

      {load.state === "loading" ? <p className="mt-2 text-muted">確認しています…</p> : null}
      {load.state === "error" ? (
        <div className="mt-2">
          <p className="text-danger">{load.message}</p>
          <button type="button" className={`${BUTTON} mt-2 border border-border`} onClick={() => void refresh()}>
            もう一度確認
          </button>
        </div>
      ) : null}

      {running ? (
        <div className="mt-2 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="break-words text-xl font-bold">{running.title}</div>
            <div className="text-xs text-muted">
              {running.startedAtLocal ? `${running.startedAtLocal.slice(11, 16)} から` : "開始時刻は不明"}
              {elapsed ? <span className="ml-3">{elapsed}</span> : null}
            </div>
          </div>
          <button type="button" disabled={busy} className={`${BUTTON} shrink-0 border border-accent font-semibold text-accent`} onClick={() => expected && void send({ action: "stop", expected })}>
            終了
          </button>
        </div>
      ) : null}

      {primary ? (
        <button type="button" disabled={busy} className={`${BUTTON} mt-3 w-full bg-accent font-semibold text-accent-foreground`} onClick={() => start(primary)}>
          {primary.name}を開始
          {running ? <span className="block text-xs font-normal">「{running.title}」を保存して切り替え</span> : null}
        </button>
      ) : null}

      {others.length > 0 ? (
        <>
          <p className="mt-3 text-xs text-muted">{running ? "ほかの項目に切り替え（記録中の分は保存）" : primary ? "ほかの項目を開始" : "項目を開始"}</p>
          <div className="mt-1.5 flex flex-wrap gap-2">
            {others.map((preset) => (
              <button key={preset.id} type="button" disabled={busy} className={`${BUTTON} border border-border`} onClick={() => start(preset)}>
                {preset.name}
              </button>
            ))}
          </div>
        </>
      ) : null}

      {status && status.presets.length === 0 ? <p className="mt-2 text-xs text-muted">YoteiFlowに登録済みの項目がありません。</p> : null}
      {message ? (
        <p role="status" className={`mt-2 text-xs ${message.tone === "error" ? "text-danger" : "text-muted"}`}>
          {message.text}
        </p>
      ) : null}
    </section>
  );
}
