/**
 * 天気・地名の、DBにもネットワークにも触れない部分。
 *
 * - 国土地理院の住所検索・市町村コード表、Open-Meteoの予報を読む
 * - 天気コードの訳語・風向き・雨とみなすしきい値
 *
 * `test/rain-check.test.ts` が固定する。
 */

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

function hourLabel(hour: number, minute: string): string {
  return `${String(hour).padStart(2, "0")}:${minute}`;
}

/** 帯に出す時間の数。開いた時刻によらず、いまの時間から24時間ぶん（23時に開けば翌22時まで。#599）。 */
export const HOURLY_SPAN = 24;

/**
 * 今日・明日の0〜24時の行から、いま（`nowDate` の `nowHour` 時台）以降の `span` 時間を切り出す。
 * 行は日付・時の順に並んでいる前提。キャッシュした行を描画のたびに切り出すため、ここは `now` だけで決まる。
 */
export function hoursFrom<T extends { date: string; hour: number }>(
  rows: T[],
  nowDate: string,
  nowHour: number,
  span = HOURLY_SPAN,
): T[] {
  const start = rows.findIndex((row) => row.date > nowDate || (row.date === nowDate && row.hour >= nowHour));
  if (start < 0) return [];
  return rows.slice(start, start + span);
}

/** 予報の、ある日のある時（毎正時）の点。無ければnull。 */
export function hourlyPoint(forecast: Forecast, date: string, hour: number): HourlyPoint | null {
  const key = `${date}T${hourLabel(hour, "00")}`;
  return forecast.hourly.find((point) => point.time === key) ?? null;
}

/* ---------------- 地名 ---------------- */

export type Coordinates = { latitude: number; longitude: number };
export type GsiCandidate = Coordinates & { title: string };

/** 国土地理院の住所検索（`AddressSearch`）の応答を読む。形の違う要素は落とす。 */
export function parseGsiSearch(json: unknown): GsiCandidate[] {
  if (!Array.isArray(json)) return [];
  const candidates: GsiCandidate[] = [];
  for (const item of json) {
    const feature = record(item);
    const coordinates = record(feature?.geometry)?.coordinates;
    const title = str(record(feature?.properties)?.title);
    if (!title || !Array.isArray(coordinates)) continue;
    const [longitude, latitude] = coordinates;
    if (typeof latitude !== "number" || typeof longitude !== "number") continue;
    candidates.push({ title, latitude, longitude });
  }
  return candidates;
}

const PREFECTURE = /^(東京都|北海道|(?:京都|大阪)府|.{2,3}県)/;
const MUNICIPALITY_SUFFIX = /[市町村区]$/;

/** 「宮城県多賀城市」→「多賀城市」。都道府県の付かない題は付いたまま返す。 */
function withoutPrefecture(title: string): string {
  return title.replace(PREFECTURE, "");
}

/**
 * 天気ページの地名検索（#695）。住所検索の候補から、市町村の題（「新潟県三条市」）だけを候補として返す。
 * 都道府県は区別のため題のまま添え（`title`）、保存・表示の名前は都道府県を除いた市町村名（`name`）。
 * 同じ地点（小数2桁）は1つにまとめ、最大 `limit` 件。地名が市町村に当たらなければ空（見当違いを出さない）。
 */
export type MunicipalityCandidate = Coordinates & { name: string; title: string };

export function municipalityCandidates(query: string, candidates: GsiCandidate[], limit = 6): MunicipalityCandidate[] {
  const text = query.trim();
  if (!text) return [];
  // 題は県名を外して比べるので、検索語の先頭の県名も外す（エリア選択は「宮城県多賀城市」で引く。#1095）
  const needle = withoutPrefecture(text).replace(/[市町村区]$/, "") || text;
  const seen = new Set<string>();
  const found: MunicipalityCandidate[] = [];
  for (const candidate of candidates) {
    const name = withoutPrefecture(candidate.title);
    if (name === candidate.title || !MUNICIPALITY_SUFFIX.test(name) || !name.includes(needle)) continue;
    const key = `${roundCoordinate(candidate.latitude)},${roundCoordinate(candidate.longitude)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    found.push({ name, title: candidate.title, latitude: candidate.latitude, longitude: candidate.longitude });
    if (found.length >= limit) break;
  }
  return found;
}

/**
 * 地理院地図の市町村コード表（`muni.js`）を読む。
 * 鍵は先頭の0を落とした数値の文字列で、政令市の区は「大阪市　北区」と全角空白で区切られている。
 */
export function parseMuniTable(text: string): Map<string, string> {
  const table = new Map<string, string>();
  const line = /MUNI_ARRAY\["(\d+)"\]\s*=\s*'[^,]*,[^,]*,[^,]*,([^']+)'/g;
  for (const match of text.matchAll(line)) {
    table.set(String(Number(match[1])), match[2].replace(/[\s　]+/g, ""));
  }
  return table;
}

/** 逆ジオコーダ（`LonLatToAddress`）の応答から市町村コード（数値）を取り出す。海上など当たらなければnull。 */
export function municipalityCodeFromReverse(json: unknown): number | null {
  const code = str(record(record(json)?.results)?.muniCd);
  if (!code || !/^\d+$/.test(code)) return null;
  return Number(code);
}

/** 逆ジオコーダ（`LonLatToAddress`）の応答から市町村名を引く。海上など当たらなければnull。 */
export function municipalityFromReverse(json: unknown, table: Map<string, string>): string | null {
  const code = municipalityCodeFromReverse(json);
  return code === null ? null : (table.get(String(code)) ?? null);
}

/* ---------------- 予報 ---------------- */

export type HourlyPoint = {
  time: string;
  code: number | null;
  temperature: number | null;
  pop: number | null;
  /** 1時間の降水量（mm）。 */
  precipitation: number | null;
  /** 地上10mの風速（m/s）。 */
  windSpeed: number | null;
  /** 風が吹いてくる方角（度。北が0で時計回り）。 */
  windDirection: number | null;
};
export type DailyPoint = { date: string; code: number | null; max: number | null; min: number | null; pop: number | null };
export type Forecast = { hourly: HourlyPoint[]; daily: DailyPoint[] };

function numbers(value: unknown): (number | null)[] {
  return Array.isArray(value) ? value.map((item) => (typeof item === "number" && Number.isFinite(item) ? item : null)) : [];
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.map((item) => (typeof item === "string" ? item : "")) : [];
}

/** Open-Meteoの `forecast` の応答を読む。時刻が無ければnull（失敗として扱う）。 */
export function parseOpenMeteo(json: unknown): Forecast | null {
  const root = record(json);
  const hourly = record(root?.hourly);
  const daily = record(root?.daily);
  const hourTimes = strings(hourly?.time);
  if (hourTimes.length === 0) return null;

  const codes = numbers(hourly?.weather_code);
  const temps = numbers(hourly?.temperature_2m);
  const pops = numbers(hourly?.precipitation_probability);
  const rains = numbers(hourly?.precipitation);
  const windSpeeds = numbers(hourly?.wind_speed_10m);
  const windDirections = numbers(hourly?.wind_direction_10m);
  const dayTimes = strings(daily?.time);
  const dayCodes = numbers(daily?.weather_code);
  const maxes = numbers(daily?.temperature_2m_max);
  const mins = numbers(daily?.temperature_2m_min);
  const dayPops = numbers(daily?.precipitation_probability_max);

  return {
    hourly: hourTimes.map((time, i) => ({ time, code: codes[i] ?? null, temperature: temps[i] ?? null, pop: pops[i] ?? null, precipitation: rains[i] ?? null, windSpeed: windSpeeds[i] ?? null, windDirection: windDirections[i] ?? null })),
    daily: dayTimes.map((date, i) => ({ date, code: dayCodes[i] ?? null, max: maxes[i] ?? null, min: mins[i] ?? null, pop: dayPops[i] ?? null })),
  };
}

const WIND_DIRECTIONS = ["北", "北東", "東", "南東", "南", "南西", "西", "北西"];

/** 風が吹いてくる方角（度）→ 8方位の呼び名（#1239）。「北の風」は北から吹く風。 */
export function windDirectionName(degrees: number): string {
  return WIND_DIRECTIONS[((Math.round(degrees / 45) % 8) + 8) % 8];
}

/** 上向きの矢印を、風が**吹いていく**向きへ回す角度（度。#1239）。北風（0）は下向き。 */
export function windArrowRotation(degrees: number): number {
  return (((degrees + 180) % 360) + 360) % 360;
}

/** 天気コードの訳語。**AIDEの `describeWeatherCode()`（`get_weather` の `summary`）と同じ表**にして、自宅と行き先で表現を揃える。 */
const WEATHER_CODE_TEXT = new Map<number, string>([
  [0, "快晴"],
  [1, "おおむね晴れ"],
  [2, "晴れ時々くもり"],
  [3, "くもり"],
  [45, "霧"],
  [48, "霧（霧氷）"],
  [51, "霧雨（弱）"],
  [53, "霧雨"],
  [55, "霧雨（強）"],
  [56, "着氷性の霧雨（弱）"],
  [57, "着氷性の霧雨（強）"],
  [61, "雨（弱）"],
  [63, "雨"],
  [65, "雨（強）"],
  [66, "着氷性の雨（弱）"],
  [67, "着氷性の雨（強）"],
  [71, "雪（弱）"],
  [73, "雪"],
  [75, "雪（強）"],
  [77, "霧雪"],
  [80, "にわか雨（弱）"],
  [81, "にわか雨"],
  [82, "にわか雨（激しい）"],
  [85, "にわか雪（弱）"],
  [86, "にわか雪（強）"],
  [95, "雷雨"],
  [96, "雷雨（ひょうをともなう）"],
  [99, "雷雨（激しいひょうをともなう）"],
]);

export function describeWeatherCode(code: number | null): string {
  if (code === null) return "不明";
  return WEATHER_CODE_TEXT.get(code) ?? `天気コード ${code}`;
}

/** 天気の文字（`describeWeatherCode()` の出力）から天気コードを引く。AIDEの日別予報はコードを持たないため。 */
export function weatherCodeOfText(text: string): number | null {
  for (const [code, label] of WEATHER_CODE_TEXT) if (label === text) return code;
  return null;
}

/** 雨とみなす降水確率（%）。 */
export const RAIN_POP = 50;

export type NextHours = { pop: number | null; rainFrom: string | null };

/**
 * `now`（`YYYY-MM-DDTHH:00` の毎正時。日本時間）から3時間の降水確率の最大と、雨（50%以上）になる最初の時刻。
 */
export function nextHours(forecast: Forecast, nowHour: string, hours = 3): NextHours {
  const index = forecast.hourly.findIndex((point) => point.time >= nowHour);
  if (index < 0) return { pop: null, rainFrom: null };
  const slice = forecast.hourly.slice(index, index + hours);
  const pops = slice.map((p) => p.pop).filter((p): p is number => p !== null);
  const rainy = slice.find((p) => p.pop !== null && p.pop >= RAIN_POP);
  return { pop: pops.length > 0 ? Math.max(...pops) : null, rainFrom: rainy ? rainy.time.slice(11, 16) : null };
}

/** 位置を丸める（小数2桁≒1km）。外部サービスへ送る値・キャッシュの鍵に使う。 */
export function roundCoordinate(value: number): number {
  return Math.round(value * 100) / 100;
}

export function isValidCoordinates(latitude: unknown, longitude: unknown): latitude is number {
  return (
    typeof latitude === "number" &&
    typeof longitude === "number" &&
    Number.isFinite(latitude) &&
    Number.isFinite(longitude) &&
    Math.abs(latitude) <= 90 &&
    Math.abs(longitude) <= 180
  );
}
