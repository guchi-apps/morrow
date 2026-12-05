import {
  ArrowDown,
  ArrowDownRight,
  ArrowRight,
  ArrowUp,
  ArrowUpRight,
  Cloud,
  CloudFog,
  CloudLightning,
  CloudSnow,
  CloudSun,
  Sun,
} from "lucide-react";

import { ScrollToNow } from "@/components/dashboard/scroll-to-now";
import type { HourCell } from "@/lib/dashboard/places";
import { diffLevel, type DiffLevel } from "@/lib/dashboard/temperature-diff";
import { describeWeatherCode, RAIN_POP, windArrowRotation, windDirectionName } from "@/lib/weather/rain-check";
import { STRIP_COLUMN_W, STRIP_LABEL_W, stripBands } from "@/lib/weather/strip-layout";
import { cn } from "@/lib/utils";

/**
 * 天気ページ（#695）の部品。1時間ごとの帯・気温の折れ線・天気アイコン。
 * サーバーコンポーネントのまま置く（`ScrollToNow` だけがクライアント）。
 */

/** 雨の強さ（傘の上の雨粒の量で表す。#1124）。表の区切りは `describeWeatherCode()` の「弱／無印／強」と同じ。 */
type RainLevel = "weak" | "medium" | "strong";

function rainLevelOf(code: number): RainLevel | null {
  if ([51, 56, 61, 66, 80].includes(code)) return "weak";
  if ([53, 63, 81].includes(code)) return "medium";
  if ([55, 57, 65, 67, 82].includes(code)) return "strong";
  return null;
}

/** 雨粒（傘の上）。弱＝点が少ない、並＝短い線、強＝長い線がたくさん。 */
const RAIN_DROPS: Record<RainLevel, string> = {
  weak: "M8 3h.01M16 3h.01",
  medium: "M6 2.5v1.5M12 2v2M18 2.5v1.5",
  strong: "M4 1v3.5M8 1v4M12 0.5v4.5M16 1v4M20 1v3.5",
};

/** 傘＋雨粒のアイコン。曇りと見分けやすいよう、雨は雲ではなく傘で出す（#1124）。 */
export function UmbrellaRainIcon({ level, className }: { level: RainLevel; className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path d="M20 15a8 8 0 0 0-16 0Z" />
      <path d="M12 15v4.5a1.8 1.8 0 0 0 3.6 0" />
      <path d={RAIN_DROPS[level]} />
    </svg>
  );
}

/** 天気コード（WMO）→ アイコン。表の区切りは `describeWeatherCode()` と同じ。雨・霧雨・にわか雨は傘（#1124）。 */
export function WeatherIcon({ code, className }: { code: number | null; className?: string }) {
  const level = code === null ? null : rainLevelOf(code);
  if (level) return <UmbrellaRainIcon level={level} className={className} />;
  const Icon =
    code === null
      ? Cloud
      : code <= 1
        ? Sun
        : code === 2
          ? CloudSun
          : code === 3
            ? Cloud
            : code <= 48
              ? CloudFog
              : code <= 86
                ? CloudSnow
                : CloudLightning;
  return <Icon className={className} aria-hidden="true" />;
}

const BAND_CLASS: Record<HourCell["placeKind"], string> = {
  home: "border border-border bg-background text-muted",
  away: "bg-accent-surface text-accent",
  move: "border border-dashed border-border font-normal text-muted",
};

/** 昨日比の矢印（#1109）。暑い側は暖色、寒い側は寒色、同じくらいは灰色。 */
const DIFF_ARROW: Record<DiffLevel, { Icon: typeof ArrowUp; label: string; className: string }> = {
  "much-warmer": { Icon: ArrowUp, label: "昨日よりかなり暑い", className: "text-accent" },
  warmer: { Icon: ArrowUpRight, label: "昨日よりやや暑い", className: "text-accent" },
  same: { Icon: ArrowRight, label: "昨日と同じくらい", className: "text-muted" },
  colder: { Icon: ArrowDownRight, label: "昨日よりやや寒い", className: "text-topic" },
  "much-colder": { Icon: ArrowDown, label: "昨日よりかなり寒い", className: "text-topic" },
};

/** 数字＋小さい単位（℃・%・mm。#1109）。 */
function Unit({ children }: { children: string }) {
  return <span className="ml-px text-[0.6em] font-normal">{children}</span>;
}

/** 風の矢印（#1239）。気温の下の昨日比の矢印（線）と取り違えないよう、塗りつぶしの矢じりにする。 */
function WindArrow({ direction }: { direction: number }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className="size-3.5" style={{ transform: `rotate(${windArrowRotation(direction)}deg)` }} aria-hidden="true">
      <path d="M12 2 19 21 12 16.5 5 21Z" />
    </svg>
  );
}

/** 帯の読み上げに添える風の文（#1239）。風速が無ければ何も言わない。 */
function windLabel({ windSpeed, windDirection }: HourCell): string {
  if (windSpeed === null) return "";
  const speed = Math.round(windSpeed);
  if (speed === 0) return " 風はほぼ無し";
  return ` ${windDirection === null ? "" : `${windDirectionName(windDirection)}の`}風${speed}メートル`;
}

/**
 * 1時間ごとの帯（#594・#609・#1109）。上から、その時間に居る場所（隣と同じなら1本）・時刻と天気・気温（昨日比の矢印つき）・
 * 降水確率（%）・1時間雨量（mm）・風（吹いていく向きの矢印と風速m/s。#1239）。グラフは無い。`nowIndex` より前は過ぎた時間で、灰色に薄くする（-1は全部が先の時間）。
 * 列は固定幅で、カードの幅に収まらないぶんは帯の中だけ横にスクロールする（ページは横に動かさない）。
 */
export function HourlyStrip({
  cells,
  nowIndex,
  resetKey,
  dateBands,
  focusIndex,
}: {
  cells: HourCell[];
  nowIndex: number;
  resetKey: string;
  /** 日付→最上段のラベル。渡すと最上段は場所ではなく日付ごとに区切る（天気ページ。#869） */
  dateBands?: Record<string, string>;
  /** 開いたとき先頭に出す列（「今」以外の日を指定されたとき）。 */
  focusIndex?: number;
}) {
  const bands = stripBands(cells, (cell) => (dateBands ? "" : `${cell.placeKind}:${cell.placeLabel}`));
  const todayDate = nowIndex >= 0 ? cells[nowIndex]?.date : undefined;

  return (
    <ScrollToNow className="overflow-x-auto overscroll-x-contain pb-1 [scrollbar-width:thin]" resetKey={resetKey}>
      <ol style={{ gridTemplateColumns: `${STRIP_LABEL_W}px`, gridAutoColumns: `${STRIP_COLUMN_W}px` }}
        className="relative grid w-max grid-flow-col gap-y-1" aria-label="1時間ごとの天気">
        {/* 項目名の列（#1456）。横スクロールしても左に残る。読み上げは各時間の aria-label が項目名を言う。 */}
        <li
          aria-hidden="true"
          style={{ gridColumn: 1, gridRow: "1 / span 6" }}
          className="sticky left-0 z-10 grid grid-rows-subgrid border-r border-border bg-surface text-center text-[0.625rem] font-bold leading-none text-muted"
        >
          <span className="row-start-2 self-center">天気</span>
          <span className="row-start-3 self-center">気温</span>
          <span className="row-start-4 self-center">降水<br />確率</span>
          <span className="row-start-5 self-center">雨量</span>
          <span className="row-start-6 flex items-center justify-center border-t border-border">風</span>
        </li>
        {bands.map((band) => (
          <li
            key={`band-${band.start}`}
            aria-hidden="true"
            style={{ gridColumn: `${band.start + 2} / span ${band.span}`, gridRow: 1 }}
            className={cn(
              "mr-0.5 rounded-md px-1.5 py-0.5 text-[0.65625rem] font-bold whitespace-nowrap",
              dateBands ? (band.cell.date === todayDate ? BAND_CLASS.away : BAND_CLASS.home) : BAND_CLASS[band.cell.placeKind],
              band.start + band.span <= nowIndex && "opacity-50 grayscale",
            )}
            title={dateBands ? (dateBands[band.cell.date] ?? band.cell.date) : band.cell.placeLabel}
          >
            {/* li に overflow を持たせると sticky の基準が li になり追従しないので、切り詰めはここで行う（#685） */}
            <span style={{ left: STRIP_LABEL_W + 4 }} className="sticky inline-block max-w-full truncate align-top">{dateBands ? (dateBands[band.cell.date] ?? band.cell.date) : band.cell.placeLabel}</span>
          </li>
        ))}
        {cells.map((cell, index) => {
          const isNow = index === nowIndex;
          const isPast = index < nowIndex;
          const time = isNow ? "今" : `${cell.hour}時`;
          const known = cell.code !== null || cell.temperature !== null || cell.pop !== null;
          return (
            <li
              key={`${cell.date}-${cell.hour}`}
              data-now={isNow ? "" : undefined}
              data-focus={index === focusIndex ? "" : undefined}
              data-hour=""
              style={{ gridColumn: index + 2, gridRow: 2 }}
              className={cn("flex flex-col items-center gap-[3px] rounded-lg pt-1 tabular-nums", isNow && "bg-topic-surface", isPast && "opacity-50 grayscale")}
              aria-label={
                known
                  ? `${cell.hour}時${isPast ? "（過ぎた時間）" : ""} ${cell.placeLabel} ${describeWeatherCode(cell.code)} ${cell.temperature === null ? "—" : Math.round(cell.temperature)}度 降水確率${cell.pop ?? "—"}% 雨量${cell.precipitation === null ? "—" : `${cell.precipitation}ミリ`}${windLabel(cell)}`
                  : `${cell.hour}時 ${cell.placeLabel} 予報なし`
              }
            >
              <span className={cn("text-[0.6875rem]", isNow ? "font-bold text-foreground" : "text-muted")}>
                {time}
              </span>
              {known ? <WeatherIcon code={cell.code} className="size-[18px] text-topic" /> : <span className="h-[18px] text-xs text-muted">—</span>}
            </li>
          );
        })}
        {cells.map((cell, index) => {
          const level = cell.temperature !== null && cell.yesterday !== null ? diffLevel(cell.temperature - cell.yesterday) : null;
          const arrow = level ? DIFF_ARROW[level] : null;
          return (
            <li
              key={`temp-${cell.date}-${cell.hour}`}
              aria-hidden="true"
              style={{ gridColumn: index + 2, gridRow: 3 }}
              className={cn(
                "flex flex-col items-center gap-px text-center text-xs font-bold tabular-nums",
                index === nowIndex && "bg-topic-surface",
                index < nowIndex && "opacity-50 grayscale",
              )}
            >
              <span className="whitespace-nowrap">
                {cell.temperature === null ? "—" : <>{Math.round(cell.temperature)}<Unit>℃</Unit></>}
              </span>
              {arrow ? <arrow.Icon className={cn("size-3", arrow.className)} aria-label={arrow.label} /> : <span className="h-3" />}
            </li>
          );
        })}
        {cells.map((cell, index) => {
          const wet = cell.pop !== null && cell.pop >= RAIN_POP;
          return (
            <li
              key={`pop-${cell.date}-${cell.hour}`}
              aria-hidden="true"
              style={{ gridColumn: index + 2, gridRow: 4 }}
              className={cn(
                "mx-px rounded-lg py-0.5 text-center text-[0.65625rem] tabular-nums",
                wet ? "bg-rain font-bold text-rain-foreground" : "text-muted",
                index === nowIndex && !wet && "bg-topic-surface",
                index < nowIndex && "opacity-50 grayscale",
              )}
            >
              {cell.pop === null ? "—" : <>{cell.pop}<Unit>%</Unit></>}
            </li>
          );
        })}
        {cells.map((cell, index) => (
          <li
            key={`mm-${cell.date}-${cell.hour}`}
            aria-hidden="true"
            style={{ gridColumn: index + 2, gridRow: 5 }}
            className={cn(
              "whitespace-nowrap text-center text-[0.65625rem] tabular-nums",
              cell.precipitation !== null && cell.precipitation > 0 ? "font-bold text-topic" : "text-muted",
              index < nowIndex && "opacity-50 grayscale",
            )}
          >
            {cell.precipitation === null ? "—" : <>{cell.precipitation === 0 ? "0" : cell.precipitation.toFixed(1)}<Unit>mm</Unit></>}
          </li>
        ))}
        {cells.map((cell, index) => {
          const speed = cell.windSpeed === null ? null : Math.round(cell.windSpeed);
          return (
            <li
              key={`wind-${cell.date}-${cell.hour}`}
              aria-hidden="true"
              style={{ gridColumn: index + 2, gridRow: 6 }}
              className={cn(
                "flex flex-col items-center gap-px border-t border-border pt-1 text-[0.6875rem] font-bold tabular-nums",
                index === nowIndex && "bg-topic-surface",
                index < nowIndex && "opacity-50 grayscale",
              )}
            >
              <span className="flex h-3.5 items-center justify-center">
                {speed !== null && speed > 0 && cell.windDirection !== null ? <WindArrow direction={cell.windDirection} /> : speed === null ? null : "・"}
              </span>
              <span className="whitespace-nowrap">{speed === null ? "—" : <>{speed}<Unit>m/s</Unit></>}</span>
            </li>
          );
        })}
      </ol>
    </ScrollToNow>
  );
}
