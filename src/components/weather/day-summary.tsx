"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { WeatherIcon } from "@/components/weather/hourly-strip";
import { STRIP_COLUMN_W, STRIP_LABEL_W } from "@/lib/weather/strip-layout";
import { dayAtColumn, splitCondition, type DaySummary } from "@/lib/weather/day-summary";
import { cn } from "@/lib/utils";

const COLUMN_W = STRIP_COLUMN_W;
/** 「今」の位置からこれ以上離れたら「今の時間に戻る」を出す（px）。 */
const AWAY_PX = COLUMN_W;

const temp = (value: number | null) => (value === null ? "—" : `${Math.round(value)}℃`);

function Diff({ diff }: { diff: string | null }) {
  if (diff === null) return null;
  return <span className="ml-1 text-xs font-normal text-muted">{diff}</span>;
}

/** 「時々」「のち」を半分のサイズにして、天気の文字に強弱をつける（#1108）。 */
function Condition({ text }: { text: string }) {
  return (
    <>
      {splitCondition(text).map((part, index) =>
        part.small ? (
          <span key={index} className="text-[0.5em]">
            {part.text}
          </span>
        ) : (
          <span key={index}>{part.text}</span>
        ),
      )}
    </>
  );
}

/** 右端の翌日の天気（#1108）。`hidden` は場所だけを取る。 */
function NextDay({ day, hidden }: { day: DaySummary; hidden: boolean }) {
  return (
    <div
      className={cn("flex w-[7rem] shrink-0 flex-col items-center gap-0.5 border-l border-border pl-3 text-center", hidden && "invisible")}
      aria-label={hidden ? undefined : `翌日 ${day.label}`}
    >
      <span className="whitespace-nowrap text-[0.6875rem] text-muted">{day.label}</span>
      <WeatherIcon code={day.code} className="size-8 text-topic" />
      <span className="whitespace-nowrap text-[0.8125rem] font-bold">
        <Condition text={day.condition} />
      </span>
      <span className="whitespace-nowrap text-[0.8125rem] tabular-nums">
        <b className="text-accent">{temp(day.max)}</b>
        <span className="mx-1 text-muted">/</span>
        <b className="text-topic">{temp(day.min)}</b>
      </span>
    </div>
  );
}

/**
 * 天気ページ上部の「表示中の日」の天気（#1078）。子の1時間ごとの帯（`data-strip-scroll`）を左右にスクロールすると、
 * 帯の表示幅の中央にある列の日へ切り替わる。「今」から離れたときだけ「今の時間に戻る」を出す（場所は常に取る）。
 */
export function DaySummaryPanel({
  summaries,
  days,
  initialDate,
  resetKey,
  children,
}: {
  summaries: Record<string, DaySummary>;
  days: string[];
  initialDate: string;
  /** 地点・日付が変わったら状態を初期化する（帯の `resetKey` と同じ値）。 */
  resetKey: string;
  children: React.ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(initialDate);
  const [away, setAway] = useState(false);

  const sync = useCallback(() => {
    const box = root.current?.querySelector<HTMLElement>("[data-strip-scroll]");
    const first = box?.querySelector<HTMLElement>("[data-hour]");
    if (!box || !first) return;
    // 左端は項目名の列に隠れるので、見えている範囲の中央を取る（#1456）
    const center = box.scrollLeft + (box.clientWidth + STRIP_LABEL_W) / 2 - first.offsetLeft;
    setActive(dayAtColumn(days, Math.floor(center / COLUMN_W)));
    const now = box.querySelector<HTMLElement>("[data-now]");
    setAway(now ? Math.abs(box.scrollLeft - Math.max(0, now.offsetLeft - STRIP_LABEL_W - COLUMN_W)) > AWAY_PX : false);
  }, [days]);

  useEffect(() => {
    const box = root.current?.querySelector<HTMLElement>("[data-strip-scroll]");
    if (!box) return;
    sync();
    box.addEventListener("scroll", sync, { passive: true });
    return () => box.removeEventListener("scroll", sync);
  }, [sync, resetKey]);

  const backToNow = () => {
    const box = root.current?.querySelector<HTMLElement>("[data-strip-scroll]");
    const now = box?.querySelector<HTMLElement>("[data-now]");
    if (!box || !now) return;
    box.scrollTo({ left: Math.max(0, now.offsetLeft - STRIP_LABEL_W - COLUMN_W), behavior: "smooth" });
  };

  const summary = summaries[active] ?? summaries[initialDate];
  const nextDate = days[days.indexOf(summary?.date ?? active) + 1];
  const next = nextDate ? summaries[nextDate] : undefined;

  return (
    <div ref={root} className="flex min-w-0 flex-col gap-2.5">
      {summary && (
        <div className="flex flex-col gap-1.5" aria-live="polite">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-muted">{summary.label}</span>
            {/* 出ていないときも場所を空け、行の高さを変えない（#1415）。invisible はフォーカス・読み上げの対象外 */}
            <button
              type="button"
              onClick={backToNow}
              className={cn(
                "shrink-0 rounded-full border border-border bg-background px-3 py-1 text-xs font-bold text-foreground hover:bg-rail-active focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
                !away && "invisible",
              )}
            >
              今の時間に戻る
            </button>
          </div>
          <div className="flex items-start justify-between gap-3">
            <div className="flex min-w-0 flex-col gap-1.5">
              <div className="flex items-center gap-3.5">
                <WeatherIcon code={summary.code} className="size-14 shrink-0 text-topic" />
                <div className="flex flex-col">
                  <span className="whitespace-nowrap text-2xl font-bold leading-tight">
                    <Condition text={summary.condition} />
                  </span>
                  {summary.pop !== null && <span className="text-sm text-muted">降水確率 {summary.pop}%</span>}
                </div>
              </div>
              <p className="text-[0.9375rem] tabular-nums">
                <b className="text-accent">{temp(summary.max)}</b>
                <Diff diff={summary.maxDiff} />
                <span className="mx-1.5 text-muted">/</span>
                <b className="text-topic">{temp(summary.min)}</b>
                <Diff diff={summary.minDiff} />
              </p>
            </div>
            {/* 幅は固定し、翌日が無い日（予報の最終日）も場所を残す。日を切り替えても区切り線と高さが動かない（#1415） */}
            <NextDay day={next ?? summary} hidden={!next} />
          </div>
        </div>
      )}
      {children}
    </div>
  );
}
