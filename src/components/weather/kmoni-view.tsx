"use client";

import { useEffect, useRef, useState } from "react";

import { cn } from "@/lib/utils";
import { kmoniTimeLabel, type KmoniFrame, type KmoniStatic } from "@/lib/weather/kmoni-core";

const MAP_W = 352;
const MAP_H = 400;
const SCALE_W = 55;
const SCALE_H = 301;
const GAP = 6;
const CANVAS_W = MAP_W + GAP + SCALE_W;
/** この秒数コマが届かなければ「止まっている」と出す */
const STALE_MS = 6_000;
/** 続けてこの回数取れなければ失敗を出す（1回の取りこぼしでは出さない） */
const FAILURES_TO_SHOW = 3;

const gif = async (base64: string): Promise<HTMLImageElement> => {
  const image = new Image();
  image.src = `data:image/gif;base64,${base64}`;
  await image.decode();
  return image;
};

type Status = { kind: "idle" } | { kind: "connecting" } | { kind: "live"; time: string; at: number; eew: boolean } | { kind: "failed"; message: string };

/**
 * 強震モニタ（防災科研）のリアルタイム震度（#1664）。地震の欄（`<details>`）が開いていて、画面に見えていて、
 * アプリが表に出ている間だけ `/api/weather/kmoni`（SSE）を繋ぐ。
 *
 * **`<canvas>` に描く**——iOSの殻のオフラインの控えは `outerHTML` を保存するので、`<img src="data:">` だと画像が控えに残り、
 * 圏外で開くと古い「リアルタイム」が出る。画像は届いたまま重ねるだけで、色から数値は読まない。
 */
export function KmoniView() {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [open, setOpen] = useState(false);
  const [onScreen, setOnScreen] = useState(false);
  const [visible, setVisible] = useState(true);
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const [attempt, setAttempt] = useState(0);
  const [now, setNow] = useState(() => Date.now());

  // 親の <details> の開閉・画面内にあるか・アプリが表にあるか
  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    // 折りたたみ（`<details>`）の中ならその開閉に合わせ、独立した画面（地震の画面。#1703）では常に開いているものとして扱う
    const details = wrap.closest("details");
    const onToggle = () => setOpen(details ? details.open : true);
    onToggle();
    details?.addEventListener("toggle", onToggle);
    const observer = new IntersectionObserver(([entry]) => setOnScreen(entry.isIntersecting));
    observer.observe(wrap);
    const onVisibility = () => setVisible(document.visibilityState === "visible");
    onVisibility();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      details?.removeEventListener("toggle", onToggle);
      observer.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  const active = open && onScreen && visible;

  useEffect(() => {
    if (!active) return;
    const source = new EventSource("/api/weather/kmoni");
    let base: { map: HTMLImageElement; scale: HTMLImageElement } | null = null;
    let failures = 0;
    let drawing = Promise.resolve();
    let closed = false;

    const draw = (realtime: HTMLImageElement, psWave: HTMLImageElement | null) => {
      const context = canvasRef.current?.getContext("2d");
      if (!context || !base) return;
      context.clearRect(0, 0, CANVAS_W, MAP_H);
      context.drawImage(base.map, 0, 0, MAP_W, MAP_H);
      context.drawImage(realtime, 0, 0, MAP_W, MAP_H);
      if (psWave) context.drawImage(psWave, 0, 0, MAP_W, MAP_H);
      context.drawImage(base.scale, MAP_W + GAP, MAP_H - SCALE_H, SCALE_W, SCALE_H);
    };

    source.addEventListener("static", (event) => {
      const data = JSON.parse((event as MessageEvent<string>).data) as KmoniStatic;
      drawing = drawing.then(async () => {
        base = { map: await gif(data.map), scale: await gif(data.scale) };
      });
    });
    source.addEventListener("frame", (event) => {
      const frame = JSON.parse((event as MessageEvent<string>).data) as KmoniFrame;
      if (!frame.ok) {
        failures += 1;
        if (failures >= FAILURES_TO_SHOW) setStatus({ kind: "failed", message: "強震モニタを取得できていません。" });
        return;
      }
      failures = 0;
      // 前のコマの描画が終わってから描く（順番が入れ替わらないように）
      drawing = drawing
        .then(async () => {
          const [realtime, psWave] = await Promise.all([gif(frame.realtime), frame.psWave ? gif(frame.psWave) : null]);
          if (closed) return;
          draw(realtime, psWave);
          setStatus({ kind: "live", time: frame.time, at: Date.now(), eew: frame.psWave !== null });
        })
        .catch(() => {});
    });
    source.addEventListener("error", () => {
      // 401・403など、ブラウザが繋ぎ直さない失敗だけ知らせる（一時的な切断は自動で繋ぎ直す）
      if (source.readyState === EventSource.CLOSED) setStatus({ kind: "failed", message: "強震モニタに接続できませんでした。" });
    });

    return () => {
      closed = true;
      source.close();
      // 閉じた・見えなくなったら前のコマの時刻を出し続けない（開き直したら「接続中」から）。失敗の表示は残す
      setStatus((current) => (current.kind === "failed" ? current : { kind: "idle" }));
    };
  }, [active, attempt]);

  // 「◯秒前」の判定のための時計（繋いでいる間だけ）
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [active]);

  const shown: Status = active && status.kind === "idle" ? { kind: "connecting" } : status;
  const stale = shown.kind === "live" && now - shown.at > STALE_MS;

  return (
    <div ref={wrapRef} className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[0.8125rem]">
        <b>強震モニタ</b>
        {shown.kind === "live" && (
          <span className={cn("text-[0.6875rem] tabular-nums", stale ? "text-danger" : "text-fair")}>
            ● {kmoniTimeLabel(shown.time)}
            {stale && " 更新が止まっています"}
          </span>
        )}
        {shown.kind === "live" && shown.eew && <span className="rounded-md bg-warn-warning px-1.5 text-[0.6875rem] font-bold text-white">緊急地震速報</span>}
        {shown.kind === "connecting" && <span className="text-[0.6875rem] text-muted">接続中…</span>}
      </div>
      {shown.kind === "failed" && (
        <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-[10px] bg-danger-surface px-3 py-2 text-[0.8125rem] text-danger">
          <span>{shown.message}</span>
          <button
            type="button"
            onClick={() => {
              setStatus({ kind: "idle" });
              setAttempt((n) => n + 1);
            }}
            className="ml-auto rounded-[9px] border border-danger/40 bg-surface px-3 py-1 text-xs font-bold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            もう一度
          </button>
        </div>
      )}
      <canvas
        ref={canvasRef}
        width={CANVAS_W}
        height={MAP_H}
        role="img"
        aria-label="強震モニタのリアルタイム震度の地図"
        className={cn("w-full max-w-[413px] rounded-[10px] bg-white", shown.kind !== "live" && "opacity-40")}
        style={{ aspectRatio: `${CANVAS_W} / ${MAP_H}` }}
      />
      <p className="text-[0.6875rem] text-muted">リアルタイム震度（地表）・1秒ごと。画面に見えている間だけ更新します。</p>
    </div>
  );
}
