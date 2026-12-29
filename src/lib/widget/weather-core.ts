import { addDays } from "@/lib/dashboard/day-offset";
import { describeWeatherCode, type Forecast, type HourlyPoint } from "@/lib/weather/rain-check";
import type { ActiveWarning, WarningLevel } from "@/lib/weather/warning-core";

/**
 * iOSウィジェット（#1482）へ返す天気の組み立て。DBにもネットワークにも触れない純粋な部分（`test/widget.test.ts`）。
 *
 * 取得（Open-Meteo・気象庁）と判定（雨とみなす基準・警報の読み取り）はWebの天気画面と同じものを使い、Swift側には持たない。
 * 時刻は日本時間の `YYYY-MM-DDTHH:00`（Open-Meteoの `timezone=Asia/Tokyo`）で扱う。
 */

/** 予報がこれより古ければ、ウィジェットは「◯◯の情報」と取得時刻を強調する */
export const STALE_FORECAST_MS = 90 * 60 * 1000;
/** 雨の見通しを見る先の時間 */
export const OUTLOOK_HOURS = 24;
/** 時間ごとの欄に載せる数（大サイズの12時間） */
export const HOURLY_COUNT = 12;
/** 雨とみなす1時間の降水量（mm） */
const RAIN_MM = 0.1;

export type RainOutlook = {
  state: "raining" | "coming" | "dry";
  label: string;
  /** Apple Watchの丸型向けの短い表記（#1796）。「15時〜」「翌5時〜」「〜17時」 */
  short: string;
};

/**
 * 雨とみなす時間。**降水量だけで決める**。天気画面の「降水確率50%以上」（`RAIN_POP`）を使うと、降水量0mmのくもりの夜でも
 * 確率が高いだけで「ずっと雨」になる（実データで確認）。降水確率は表示だけ（大サイズ）。
 */
function isRainy(point: HourlyPoint): boolean {
  return (point.precipitation ?? 0) >= RAIN_MM;
}

/** `2026-12-07T05:00` を、`nowDate` から見た「5時」「明日5時」に */
function hourLabel(time: string, nowDate: string): string {
  const hour = Number(time.slice(11, 13));
  const date = time.slice(0, 10);
  const prefix = date === nowDate ? "" : date === addDays(nowDate, 1) ? "明日" : `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))} `;
  return `${prefix}${hour}時`;
}

/** `hourLabel()` の短い版。見通しは24時間なので、今日でなければ翌日 */
function shortHour(time: string, nowDate: string): string {
  return `${time.slice(0, 10) === nowDate ? "" : "翌"}${Number(time.slice(11, 13))}時`;
}

/**
 * 今から雨が降るか。`nowHour` は日本時間の毎正時（`2026-12-06T14:00`）。いまの時間が雨なら「◯時ごろやむ」、
 * 雨でなければ先の `OUTLOOK_HOURS` 時間で最初に雨になる時間を「◯時ごろから雨」。予報は1時間単位なので「ごろ」。
 * 予報の範囲に今の時間が無ければ null（出さない）。
 */
export function rainOutlook(forecast: Forecast, nowHour: string): RainOutlook | null {
  const index = forecast.hourly.findIndex((point) => point.time >= nowHour);
  if (index < 0) return null;
  const nowDate = nowHour.slice(0, 10);
  const current = forecast.hourly[index];

  if (isRainy(current)) {
    const stop = forecast.hourly.slice(index + 1, index + 1 + OUTLOOK_HOURS).find((point) => !isRainy(point));
    return stop
      ? { state: "raining", label: `${hourLabel(stop.time, nowDate)}ごろやむ`, short: `〜${shortHour(stop.time, nowDate)}` }
      : { state: "raining", label: "今日は雨が続きそう", short: "雨" };
  }
  const start = forecast.hourly.slice(index + 1, index + 1 + OUTLOOK_HOURS).find(isRainy);
  if (start) return { state: "coming", label: `${hourLabel(start.time, nowDate)}ごろから雨`, short: `${shortHour(start.time, nowDate)}〜` };
  return { state: "dry", label: `${OUTLOOK_HOURS}時間は雨なし`, short: "雨なし" };
}

const LEVEL_SUFFIX = /(特別警報|危険警報|警報|注意報)$/;

/**
 * 警報の短い名前。「レベル3 大雨警報」→「大雨」、「雷注意報」→「雷」。区分（注意報・警報など）は名前でなく色で表す
 * （ホーム画面。色の出ないロック画面だけ、区分の文字を残す）。
 */
export function shortWarningName(name: string): string {
  const short = name.replace(/^レベル\d+\s*/, "").replace(LEVEL_SUFFIX, "");
  return short === "" ? name : short;
}

/** ロック画面用の区分の文字（色が出ない）。気象庁の区分名 */
const LEVEL_WORD: Record<WarningLevel, string> = { 2: "注意報", 3: "警報", 4: "危険警報", 5: "特別警報" };

export type WidgetWarning = { name: string; level: WarningLevel; levelWord: string };

export type WidgetWarnings =
  | { status: "ok"; items: WidgetWarning[] }
  /** 海上など、市町村が決まらない地点 */
  | { status: "outside" }
  | { status: "error" };

export function toWidgetWarnings(warnings: ActiveWarning[]): WidgetWarnings {
  return {
    status: "ok",
    items: warnings.map((warning) => ({ name: shortWarningName(warning.name), level: warning.level, levelWord: LEVEL_WORD[warning.level] })),
  };
}

export type WidgetWeather = {
  /** 利用者の印（`widgetOwnerStamp()`）。ウィジェットの控えが別の利用者のものでないかの照合に使う */
  owner: string;
  /** `here`＝現在地・`home`＝自宅・`place`＝天気画面で登録した地点（#1491）。座標は小数2桁に丸めた値で、タップで天気画面を開くURLに使う（#1503） */
  place: { name: string; kind: "here" | "home" | "place"; latitude: number; longitude: number };
  /** 予報を取った時刻（ISO）。取り直しに失敗して古い控えを返した回は、その控えを取った時刻 */
  forecastAt: string;
  /** `forecastAt` が古い（`STALE_FORECAST_MS` 超） */
  stale: boolean;
  now: { code: number | null; text: string; temperature: number | null; precipitation: number | null; pop: number | null };
  today: { max: number | null; min: number | null; pop: number | null };
  rain: RainOutlook | null;
  /** 次の時間から `HOURLY_COUNT` 時間ぶん */
  hourly: { hour: number; code: number | null; temperature: number | null; precipitation: number | null; pop: number | null }[];
  warnings: WidgetWarnings;
};

/** 日本時間の `{ date, hour }`（`now` は取得したいときのms）。サーバーのタイムゾーンに依らない */
export function jstNow(now: number): { date: string; hour: number } {
  const jst = new Date(now + 9 * 60 * 60 * 1000).toISOString();
  return { date: jst.slice(0, 10), hour: Number(jst.slice(11, 13)) };
}

/** 予報・時刻・警報から、ウィジェットへ返す形を作る。今の時間の点が予報に無ければ null（失敗として扱わせる） */
export function buildWidgetWeather(input: {
  owner: string;
  place: WidgetWeather["place"];
  forecast: Forecast;
  fetchedAt: number;
  now: number;
  warnings: WidgetWarnings;
}): WidgetWeather | null {
  const { date, hour } = jstNow(input.now);
  const nowHour = `${date}T${String(hour).padStart(2, "0")}:00`;
  const index = input.forecast.hourly.findIndex((point) => point.time === nowHour);
  if (index < 0) return null;
  const current = input.forecast.hourly[index];
  const day = input.forecast.daily.find((point) => point.date === date) ?? null;

  return {
    owner: input.owner,
    place: input.place,
    forecastAt: new Date(input.fetchedAt).toISOString(),
    stale: input.now - input.fetchedAt > STALE_FORECAST_MS,
    now: {
      code: current.code,
      text: describeWeatherCode(current.code),
      temperature: current.temperature,
      precipitation: current.precipitation,
      pop: current.pop,
    },
    today: { max: day?.max ?? null, min: day?.min ?? null, pop: day?.pop ?? null },
    rain: rainOutlook(input.forecast, nowHour),
    hourly: input.forecast.hourly.slice(index + 1, index + 1 + HOURLY_COUNT).map((point) => ({
      hour: Number(point.time.slice(11, 13)),
      code: point.code,
      temperature: point.temperature,
      precipitation: point.precipitation,
      pop: point.pop,
    })),
    warnings: input.warnings,
  };
}
