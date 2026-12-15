import { municipalityOf } from "@/lib/weather/geocode";
import {
  activeTsunami,
  latestTsunamiReport,
  localQuakes,
  majorQuakes,
  parseQuakeList,
  type ActiveTsunami,
  type LocalQuake,
  type Quake,
} from "@/lib/weather/quake-core";
import type { Coordinates } from "@/lib/weather/rain-check";

/**
 * 地点の地震と、発表中の津波を気象庁から取る（#1664）。キーも依存も要らないが、**公開仕様ではない**JSON。
 * 一覧は30秒、津波の詳細は1分、プロセス内に持つ。失敗は持たず、古い値でも代用しない（揺れ・津波を見落とした表示を出さない）。
 */

const BASE_URL = "https://www.jma.go.jp/bosai";
const QUAKE_LIST_URL = `${BASE_URL}/quake/data/list.json`;
const TSUNAMI_LIST_URL = `${BASE_URL}/tsunami/data/list.json`;
const LIST_TTL_MS = 30 * 1000;
const DETAIL_TTL_MS = 60 * 1000;
const TIMEOUT_MS = 5_000;

export const JMA_QUAKE_PAGE = `${BASE_URL}/map.html#contents=earthquake_map`;
export const JMA_TSUNAMI_PAGE = `${BASE_URL}/map.html#contents=tsunami`;

const cache = new Map<string, { value: unknown; expiresAt: number }>();

async function fetchJson(url: string, ttl: number): Promise<unknown> {
  const hit = cache.get(url);
  if (hit && hit.expiresAt > Date.now()) return hit.value;
  const response = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS), cache: "no-store" });
  if (!response.ok) throw new Error(`気象庁が ${response.status} を返しました`);
  const value: unknown = await response.json();
  cache.set(url, { value, expiresAt: Date.now() + ttl });
  return value;
}

export type TsunamiResult = { status: "ok"; tsunami: ActiveTsunami | null } | { status: "error" };

/** いま発表中の津波（警報・注意報・予報）。地点によらない */
export async function currentTsunami(now = Date.now()): Promise<TsunamiResult> {
  try {
    const file = latestTsunamiReport(await fetchJson(TSUNAMI_LIST_URL, LIST_TTL_MS));
    if (!file) return { status: "ok", tsunami: null };
    // ファイル名は一覧に書かれた値。パスを組み立てる前に形を確かめる
    if (!/^[0-9A-Za-z_]+\.json$/.test(file)) throw new Error(`津波情報のファイル名が想定外です: ${file}`);
    return { status: "ok", tsunami: activeTsunami(await fetchJson(`${BASE_URL}/tsunami/data/${file}`, DETAIL_TTL_MS), now) };
  } catch (error) {
    console.warn("[weather] 津波情報を取得できませんでした", error instanceof Error ? error.message : error);
    return { status: "error" };
  }
}

/** 直近の地震の一覧（通知の判定用。30秒のキャッシュを天気画面と共有する）。取れなければ投げる */
export async function recentQuakes(): Promise<Quake[]> {
  return parseQuakeList(await fetchJson(QUAKE_LIST_URL, LIST_TTL_MS));
}

export type PlaceQuakes =
  | { status: "ok"; municipality: string; local: LocalQuake[]; major: Quake[] }
  /** 海上など、市町村が決まらない地点（全国の大きな地震だけ出す） */
  | { status: "outside"; major: Quake[] }
  | { status: "error" };

/** 地点の市町村で24時間以内に揺れた地震と、全国の大きな地震 */
export async function quakesAt(point: Coordinates, now = Date.now()): Promise<PlaceQuakes> {
  try {
    const [municipality, json] = await Promise.all([municipalityOf(point), fetchJson(QUAKE_LIST_URL, LIST_TTL_MS)]);
    const quakes = parseQuakeList(json);
    const major = majorQuakes(quakes, now);
    if (!municipality) return { status: "outside", major };
    return { status: "ok", municipality: municipality.name, local: localQuakes(quakes, municipality.code, now), major };
  } catch (error) {
    console.warn("[weather] 地震情報を取得できませんでした", error instanceof Error ? error.message : error);
    return { status: "error" };
  }
}
