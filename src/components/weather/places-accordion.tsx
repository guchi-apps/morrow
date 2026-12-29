"use client";

import { ChevronDown } from "lucide-react";
import { type ReactNode, useId, useState } from "react";

import { Bar } from "@/components/ui/page-skeleton";
import { useSwitchingPlace } from "@/components/weather/place-switching";
import { cn } from "@/lib/utils";

/**
 * 天気ページの「登録した地点」（#1418）。幅1024px未満では閉じたアコーディオンにして、1行に選択中の地点と
 * 登録件数だけを出す（現在の天気をヘッダーのすぐ下から見せるため）。1024px以上は左の列で常に開いたまま。
 *
 * 一覧の行は同じ `/weather` のクエリ違いへの遷移で、この部品は作り直されず開閉の状態が残る。行を押したら閉じ、
 * 検索・エリアから移ったときは呼び出し側が選択中の地点を `key` に渡して閉じた状態で作り直す。
 */
export function PlacesAccordion({
  current,
  registeredCount,
  max,
  defaultOpen,
  children,
}: {
  /** 閉じた行に出す選択中の地点（アイコン・名前） */
  current: ReactNode;
  /** 登録（`WeatherPlace`）の件数。自宅・現在地の行は数えない */
  registeredCount: number;
  max: number;
  defaultOpen: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const listId = useId();
  // 切り替え中は前の地点の名前・気温・選択の印を出さない（#1818）
  const switching = useSwitchingPlace();
  const count = `登録 ${registeredCount}／${max}件`;

  return (
    <section aria-label="登録した地点" data-switching={switching === null ? undefined : ""} className="group/places flat-sec flex min-w-0 flex-col gap-1 max-lg:py-1.5 lg:border-r lg:!px-4">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-controls={listId}
        className="flex w-full items-center gap-2 rounded-lg px-1 py-1.5 text-left text-[0.8125rem] hover:bg-rail-active focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent lg:hidden"
      >
        <span className="shrink-0 text-xs font-bold tracking-[0.06em] text-muted">地点</span>
        <span className="flex min-w-0 flex-1 items-center gap-1.5 font-bold">
          {switching === null ? (
            current
          ) : (
            <>
              <span className="truncate">{switching}</span>
              <Bar className="h-2.5 w-20 shrink-0" />
            </>
          )}
        </span>
        <span className="shrink-0 text-[0.6875rem] tabular-nums text-muted">{count}</span>
        <ChevronDown className={cn("size-4 shrink-0 text-muted transition-transform", open && "rotate-180")} aria-hidden="true" />
      </button>
      <h3 className="flex items-baseline justify-between gap-2 px-1 pb-1 text-xs font-bold tracking-[0.06em] text-muted max-lg:hidden">
        登録した地点
        <span className="text-[0.6875rem] font-normal tracking-normal tabular-nums">{count}</span>
      </h3>
      <div
        id={listId}
        // 行（リンク）を押したら閉じる。同じ地点を押し直したときも閉じる
        onClick={(e) => (e.target as HTMLElement).closest("a") && setOpen(false)}
        className={cn("flex flex-col gap-1", !open && "max-lg:hidden")}
      >
        {children}
        <p className="px-1 pt-1 text-[0.6875rem] text-muted lg:hidden">地点は{max}件まで登録できます</p>
      </div>
    </section>
  );
}
