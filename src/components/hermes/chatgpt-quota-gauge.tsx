"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { useHeaderSlot } from "@/components/chat/header-actions";
import {
  QUOTA_WINDOWS,
  formatResetAt,
  formatUntil,
  gaugeValueOf,
  type ChatgptQuota,
  type GaugeValue,
  type QuotaLevel,
} from "@/lib/quota/chatgpt-quota-core";

/**
 * チャットのヘッダーのChatGPTサブスクの残り枠（#1444）。4分の3円のゲージを「5h」「週」の2つ並べる。
 * 読み方はIssueDeckのヘッダーと同じで、**塗り＝使った割合、細い目盛り＝枠の時間の経過**。押すと内訳
 * （スマホは下からのシート、md以上はヘッダーの下に出る小さな枠）。取れないときは灰色の輪と「—」で、余裕があるようには見せない（#214）。
 *
 * 取り直すのは、開いたとき・ターンが終わったとき（`running` が偽へ戻った）・アプリへ戻ったとき・5分ごと。
 */

const REFRESH_MS = 5 * 60 * 1000;
const CLOCK_MS = 30 * 1000;

const SIZE = 30;
const CENTER = SIZE / 2;
const RADIUS = 12;
/** 左下（135°）から時計回りに270° */
const START_DEG = 135;
const SWEEP_DEG = 270;

function point(radius: number, percent: number): [number, number] {
  const rad = ((START_DEG + (SWEEP_DEG * percent) / 100) * Math.PI) / 180;
  const round = (value: number) => Math.round(value * 100) / 100;
  return [round(CENTER + radius * Math.cos(rad)), round(CENTER + radius * Math.sin(rad))];
}

function arcPath(percent: number): string {
  const [x1, y1] = point(RADIUS, 0);
  const [x2, y2] = point(RADIUS, percent);
  const large = (SWEEP_DEG * percent) / 100 > 180 ? 1 : 0;
  return `M${x1} ${y1}A${RADIUS} ${RADIUS} 0 ${large} 1 ${x2} ${y2}`;
}

const FILL: Record<QuotaLevel, string> = { ok: "stroke-accent", warn: "stroke-amber-500", danger: "stroke-danger" };
const TEXT: Record<QuotaLevel, string> = { ok: "fill-foreground", warn: "fill-foreground", danger: "fill-danger" };
const BAR: Record<QuotaLevel, string> = { ok: "bg-accent", warn: "bg-amber-500", danger: "bg-danger" };

function Gauge({ value, text }: { value: GaugeValue | null; text: string }) {
  const tick = value?.elapsed ?? null;
  const [x1, y1] = tick === null ? [0, 0] : point(RADIUS - 3, tick);
  const [x2, y2] = tick === null ? [0, 0] : point(RADIUS + 3, tick);
  return (
    <svg width={SIZE} height={SIZE} viewBox={`0 0 ${SIZE} ${SIZE}`} aria-hidden="true" className="shrink-0">
      <path d={arcPath(100)} fill="none" strokeWidth={3.5} strokeLinecap="round" className="stroke-border" />
      {value && value.used > 0 && (
        <path d={arcPath(value.used)} fill="none" strokeWidth={3.5} strokeLinecap="round" className={FILL[value.level]} />
      )}
      {tick !== null && (
        <g strokeLinecap="round">
          <line x1={x1} y1={y1} x2={x2} y2={y2} strokeWidth={3.6} className="stroke-surface" />
          <line x1={x1} y1={y1} x2={x2} y2={y2} strokeWidth={1.8} className="stroke-muted" />
        </g>
      )}
      <text x={CENTER} y={CENTER + 3.5} textAnchor="middle" fontSize={9} fontWeight={600} className={value ? TEXT[value.level] : "fill-muted"}>
        {text}
      </text>
    </svg>
  );
}

function failureText(quota: ChatgptQuota | null): string | null {
  if (!quota) return null;
  if (quota.status === "unconnected") return "AIDEが未接続のため、残り枠を取得できません。";
  if (quota.status === "failed") return `残り枠を取得できませんでした（${quota.reason}）。`;
  return null;
}

export function ChatgptQuotaGauge({ running }: { running: boolean }) {
  const slot = useHeaderSlot();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [quota, setQuota] = useState<ChatgptQuota | null>(null);
  const [failedFetch, setFailedFetch] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [open, setOpen] = useState(false);

  const [revision, setRevision] = useState(0);

  useEffect(() => {
    const again = () => setRevision((value) => value + 1);
    const timer = window.setInterval(again, REFRESH_MS);
    const clock = window.setInterval(() => setNow(Date.now()), CLOCK_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") again();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      window.clearInterval(clock);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  // 開いたとき・上の契機・ターンが終わったとき（`running` が偽へ戻った）に取り直す。実行中は引かない
  // （使った分はターンの後に反映される。値はops-dashboardの集約なので数分遅れうる）
  useEffect(() => {
    if (running) return;
    const controller = new AbortController();
    fetch("/api/hermes/quota", { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error(String(response.status));
        setQuota((await response.json()) as ChatgptQuota);
        setFailedFetch(false);
      })
      .catch(() => {
        // 取れなかった回は前の表示のまま（初回だけ「—」になる）
        if (!controller.signal.aborted) setFailedFetch(true);
      })
      .finally(() => {
        if (!controller.signal.aborted) setNow(Date.now());
      });
    return () => controller.abort();
  }, [revision, running]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  const windows = quota?.status === "ok" ? quota.windows : [];
  const failed = failureText(quota) ?? (failedFetch && !quota ? "残り枠を取得できませんでした。" : null);
  const loaded = quota !== null || failedFetch;
  const entries = QUOTA_WINDOWS.map((meta) => {
    const window = windows.find((w) => w.key === meta.key);
    return { ...meta, window, value: gaugeValueOf(window, now) };
  });
  const summary = failed
    ? "ChatGPTの残り枠: 取得できません"
    : `ChatGPTの残り枠: ${entries.map((e) => `${e.label} ${e.value ? `残り${Math.round(e.value.remaining)}%` : "不明"}`).join("、")}`;

  const button = (
    <button
      type="button"
      onClick={() => setOpen(true)}
      aria-label={summary}
      title={summary}
      aria-haspopup="dialog"
      className="relative -order-1 inline-flex h-[34px] shrink-0 items-center gap-0.5 rounded-[10px] px-1 transition-colors hover:bg-rail-active"
    >
      {entries.map((entry) => (
        <Gauge key={entry.key} value={entry.value} text={loaded && !entry.value ? "—" : entry.short} />
      ))}
    </button>
  );

  return (
    <>
      {slot ? createPortal(button, slot) : null}
      <dialog
        ref={dialogRef}
        aria-label="ChatGPT サブスクの残り枠"
        onClose={() => setOpen(false)}
        onClick={(e) => e.target === e.currentTarget && dialogRef.current?.close()}
        className="fixed inset-x-0 bottom-[var(--keyboard-inset)] top-auto m-0 mx-auto max-h-[min(85dvh,calc(var(--app-height)-1rem))] w-full max-w-[560px] overflow-y-auto rounded-t-[18px] border border-border bg-surface p-0 text-foreground backdrop:bg-black/55 md:bottom-auto md:left-auto md:right-6 md:top-[60px] md:mx-0 md:w-80 md:rounded-[14px] md:shadow-xl md:backdrop:bg-transparent"
      >
        <div className="flex flex-col gap-3 px-4 pb-[calc(1.25rem+var(--app-bottom-inset))] pt-3 md:pb-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-[0.875rem] font-bold">ChatGPT サブスクの残り枠</h2>
            <button type="button" onClick={() => dialogRef.current?.close()} aria-label="閉じる" className="rounded-md px-2 py-1 text-lg leading-none text-muted hover:bg-rail-active">
              ✕
            </button>
          </div>

          {failed ? (
            <p className="text-sm text-danger">{failed}</p>
          ) : (
            entries.map((entry) => (
              <div key={entry.key} className="flex flex-col gap-1">
                <div className="flex justify-between text-[0.8125rem]">
                  <span>{entry.label}</span>
                  <span className={`font-semibold tabular-nums ${entry.value?.level === "danger" ? "text-danger" : ""}`}>
                    {entry.value ? `残り ${Math.round(entry.value.remaining)}%` : "不明"}
                  </span>
                </div>
                <div className="relative h-2 rounded bg-border">
                  {entry.value && <span className={`absolute inset-y-0 left-0 rounded ${BAR[entry.value.level]}`} style={{ width: `${entry.value.used}%` }} />}
                  {entry.value?.elapsed != null && (
                    <span className="absolute -inset-y-[3px] w-0.5 rounded bg-muted" style={{ left: `calc(${entry.value.elapsed}% - 1px)` }} />
                  )}
                </div>
                <span className="text-[0.71875rem] text-muted">
                  {entry.window?.resetsAt
                    ? entry.value
                      ? `${formatResetAt(entry.window.resetsAt, now)}にリセット（${formatUntil(entry.window.resetsAt, now)}）`
                      : "リセット済み（新しい値を待っています）"
                    : entry.window
                      ? "リセット時刻は不明"
                      : "値が届いていません"}
                </span>
              </div>
            ))
          )}

          <p className="border-t border-border pt-2 text-[0.6875rem] text-muted">
            {quota?.status === "ok" && quota.fetchedAt ? `${formatResetAt(quota.fetchedAt, now)}時点の値（ops-dashboard経由）。` : ""}
            塗りが使った割合、縦線が時間の経過。
          </p>
        </div>
      </dialog>
    </>
  );
}
