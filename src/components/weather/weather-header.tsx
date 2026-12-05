"use client";

import { ChevronLeft, ChevronRight, Map as MapIcon, Search } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { HEADER_ICON_BUTTON, useHeaderSlot, useHeaderStatusSlot } from "@/components/chat/header-actions";
import { AreaList } from "@/components/weather/area-list";
import { cn } from "@/lib/utils";

type View = "search" | "area";

/**
 * 天気ページのヘッダー（#1418）。取得時刻は見出しの右下、🔍はヘッダー右上に出し、本文の上部を空けて
 * 現在の天気をヘッダーのすぐ下から見せる。🔍は下から出るシートを開き、市町村名の検索と「エリアから選ぶ」を
 * 同じシートの中で切り替える（エリアの一覧は `AreaList`）。シートの中身は開いている間だけ描く。
 */
export function WeatherHeader({ time, q }: { time: string; q: string }) {
  const actionSlot = useHeaderSlot();
  const statusSlot = useHeaderStatusSlot();
  const ref = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<View>("search");

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  const status = <span className="pb-px text-[0.6875rem] tabular-nums text-muted">{time} 時点</span>;
  const button = (
    <button
      type="button"
      onClick={() => {
        setView("search");
        setOpen(true);
      }}
      aria-label="地点を探す"
      title="地点を探す（市町村名・エリア）"
      aria-haspopup="dialog"
      className={HEADER_ICON_BUTTON}
    >
      <Search className="size-4" aria-hidden="true" />
    </button>
  );

  return (
    <>
      {statusSlot && createPortal(status, statusSlot)}
      {actionSlot && createPortal(button, actionSlot)}
      <dialog
        ref={ref}
        aria-label={view === "area" ? "エリアから選ぶ" : "地点を探す"}
        onClose={() => setOpen(false)}
        onClick={(e) => e.target === e.currentTarget && ref.current?.close()}
        className={cn(
          "fixed inset-x-0 bottom-[var(--keyboard-inset)] top-auto m-0 mx-auto max-h-[min(85dvh,calc(var(--app-height)-1rem))] w-full max-w-[560px] overflow-hidden rounded-t-[18px] border border-border bg-surface p-0 text-foreground backdrop:bg-black/55 md:inset-y-0 md:my-auto md:rounded-[18px]",
          // エリアの一覧は長いので高さを固定して中でスクロールさせる。検索だけのときは中身の高さ
          view === "area" && "h-[min(85dvh,calc(var(--app-height)-1rem))] md:h-[min(640px,80dvh)]",
        )}
      >
        {open && (
          <div className="flex h-full flex-col">
            <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-3">
              <div className="flex min-w-0 items-center gap-1">
                {view === "area" && (
                  <button
                    type="button"
                    onClick={() => setView("search")}
                    aria-label="戻る"
                    className="-ml-2 grid size-8 shrink-0 place-items-center rounded-md text-muted hover:bg-rail-active"
                  >
                    <ChevronLeft className="size-4" aria-hidden="true" />
                  </button>
                )}
                <div className="flex min-w-0 flex-col">
                  <h2 className="text-[0.9375rem] font-bold">{view === "area" ? "エリアから選ぶ" : "地点を探す"}</h2>
                  <span className="text-[0.6875rem] text-muted">
                    {view === "area" ? "市町村を押すとその地点の天気を開きます" : "市町村名で探すか、エリアから選びます"}
                  </span>
                </div>
              </div>
              <button type="button" onClick={() => ref.current?.close()} aria-label="閉じる" className="rounded-md px-2 py-1 text-lg leading-none text-muted hover:bg-rail-active">
                ✕
              </button>
            </div>

            {view === "area" ? (
              <AreaList onDone={() => setOpen(false)} />
            ) : (
              <div className="flex flex-col gap-3 px-4 pb-[calc(1.25rem+var(--app-bottom-inset))] pt-3">
                {/* 送ると素のGETで開き直すので、結果はこれまでどおり画面の上に並ぶ */}
                <form action="/weather" method="get" role="search" className="flex items-center gap-2">
                  <span className="flex min-w-0 flex-1 items-center gap-1.5 rounded-[9px] border border-border bg-surface px-2.5">
                    <Search className="size-3.5 shrink-0 text-muted" aria-hidden="true" />
                    <input
                      type="search"
                      name="q"
                      defaultValue={q}
                      maxLength={40}
                      autoFocus
                      placeholder="市町村名で地点を探す"
                      aria-label="地名で検索"
                      // iOSは16px未満の入力欄で画面を拡大するので、文字は16pxにする
                      className="min-w-0 flex-1 bg-transparent py-2 text-base outline-none placeholder:text-muted"
                    />
                  </span>
                  <button
                    type="submit"
                    className="rounded-[9px] bg-foreground px-3.5 py-2.5 text-xs font-bold text-background focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                  >
                    検索
                  </button>
                </form>
                <button
                  type="button"
                  onClick={() => setView("area")}
                  className="flex w-full items-center gap-2 rounded-[10px] border border-border px-3 py-2.5 text-left text-[0.8125rem] font-bold hover:bg-rail-active focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                >
                  <MapIcon className="size-4 shrink-0 text-muted" aria-hidden="true" />
                  <span className="min-w-0 flex-1">エリアから選ぶ</span>
                  <ChevronRight className="size-4 shrink-0 text-muted" aria-hidden="true" />
                </button>
              </div>
            )}
          </div>
        )}
      </dialog>
    </>
  );
}
