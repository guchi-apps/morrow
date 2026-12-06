import { municipalityOf } from "@/lib/weather/geocode";
import type { Coordinates } from "@/lib/weather/rain-check";
import { activeWarnings, findMunicipalArea, isFeedStale, type ActiveWarning } from "@/lib/weather/warning-core";

/**
 * 地点の注意報・警報・特別警報を気象庁から取る（#1464）。キーも依存も要らないが、**公開仕様ではない**JSON。
 * 警報は1分（気象庁の応答の `max-age` と同じ）、区域の表は24時間、プロセス内に持つ。失敗は持たず、古い値でも代用しない
 * （解除・切り替えを見落とした表示を出さない）。全国分のファイルが更新されていなければ、取れても失敗にする（#1469）。
 */

const BASE_URL = "https://www.jma.go.jp/bosai";
const AREA_URL = `${BASE_URL}/common/const/area.json`;
const FLOOD_URL = `${BASE_URL}/flood/data/r8/flood_xml.json`;
/** 配信が生きているかを見るためだけの全国分のファイル（約1MB。HEADで時刻だけ読む） */
const FEED_URL = `${BASE_URL}/warning/data/r8/map.json`;
const FEED_TTL_MS = 10 * 60 * 1000;
const DATA_TTL_MS = 60 * 1000;
const AREA_TTL_MS = 24 * 60 * 60 * 1000;
const TIMEOUT_MS = 5_000;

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

let feedCheckedUntil = 0;

/** 配信が止まっていれば投げる。生きていた結果だけ覚える */
async function assertFeedAlive(): Promise<void> {
  if (feedCheckedUntil > Date.now()) return;
  const response = await fetch(FEED_URL, { method: "HEAD", signal: AbortSignal.timeout(TIMEOUT_MS), cache: "no-store" });
  if (!response.ok) throw new Error(`気象庁の全国分のファイルが ${response.status} を返しました`);
  const lastModified = response.headers.get("last-modified");
  if (isFeedStale(lastModified, Date.now())) throw new Error(`気象庁の警報の配信が更新されていません（Last-Modified: ${lastModified}）`);
  feedCheckedUntil = Date.now() + FEED_TTL_MS;
}

export type PlaceWarnings =
  | { status: "ok"; municipality: string; warnings: ActiveWarning[]; reportedAt: string | null; floodFailed: boolean; url: string }
  /** 海上など、市町村が決まらない地点 */
  | { status: "outside" }
  | { status: "error" };

export const JMA_WARNING_PAGE = `${BASE_URL}/warning/`;

export async function warningsAt(point: Coordinates): Promise<PlaceWarnings> {
  try {
    const municipality = await municipalityOf(point);
    if (!municipality) return { status: "outside" };
    const area = findMunicipalArea(await fetchJson(AREA_URL, AREA_TTL_MS), municipality);
    if (!area) throw new Error(`市町村 ${municipality.code} に当たる区域がありません`);
    const [, weather, flood] = await Promise.all([
      assertFeedAlive(),
      fetchJson(`${BASE_URL}/warning/data/r8/${area.officeCode}.json`, DATA_TTL_MS),
      fetchJson(FLOOD_URL, DATA_TTL_MS).catch(() => null),
    ]);
    return {
      status: "ok",
      municipality: area.name,
      ...activeWarnings(weather, flood, area.areas),
      url: `${JMA_WARNING_PAGE}#area_type=class20s&area_code=${area.areas[0].code}&lang=ja`,
    };
  } catch (error) {
    console.warn("[weather] 注意報・警報を取得できませんでした", error instanceof Error ? error.message : error);
    return { status: "error" };
  }
}
