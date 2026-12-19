import { PLACES_RETURNED, buildOverpassQuery, nearest, parseOverpass, type Place, type PlacesQuery, type Point } from "./core.ts";

/**
 * Overpass API（OpenStreetMap）で近くのお店を引く（#1739）。**送るのは丸めた座標と探す内容だけ。**
 * Nodeの既定のUser-Agent（`node`）は406で断られるので、アプリ名のUser-Agentを必ず付ける
 * （個人情報は入れない）。公開サーバーは30秒以上かかることがあるので、打ち切りは長めにする。
 * 結果はプロセス内に10分覚える（DB・ログに残さない）。走っている同じ検索は1回を共有する。
 */

export const OVERPASS_URL = "https://overpass-api.de/api/interpreter";
export const OVERPASS_USER_AGENT = "morrow-places/1.0";
/** 取り直しを含めた打ち切り。画面の手前の中継（60秒で切れうる）より短くする。 */
const TIMEOUT_MS = 55_000;
/** 混雑の断り（すぐ返る502など）は、間を置いて取り直す。 */
const BUSY_STATUSES = new Set([429, 502, 503, 504]);
const RETRIES = 2;
export const RETRY_WAIT_MS = 3_000;
const CACHE_MS = 10 * 60_000;
const CACHE_LIMIT = 50;

const cache = new Map<string, { at: number; places: Place[] }>();
const running = new Map<string, Promise<Place[] | null>>();

async function post(body: string, fetcher: typeof fetch, retryWaitMs: number): Promise<Response> {
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  for (let attempt = 0; ; attempt++) {
    const response = await fetcher(OVERPASS_URL, {
      method: "POST",
      headers: { "User-Agent": OVERPASS_USER_AGENT, "Content-Type": "application/x-www-form-urlencoded" },
      body,
      signal,
    });
    if (attempt >= RETRIES || !BUSY_STATUSES.has(response.status)) return response;
    await new Promise((resolve) => setTimeout(resolve, retryWaitMs));
  }
}

async function request(query: PlacesQuery, origin: Point, fetcher: typeof fetch, retryWaitMs: number): Promise<Place[] | null> {
  try {
    const body = new URLSearchParams({ data: buildOverpassQuery(query, origin) }).toString();
    const response = await post(body, fetcher, retryWaitMs);
    if (!response.ok) {
      console.warn(`[aide-bot] 店舗の検索に失敗（HTTP ${response.status}）`);
      return null;
    }
    const places = parseOverpass(await response.json(), query);
    if (!places) console.warn("[aide-bot] 店舗の検索の応答を読めなかった");
    return places ? nearest(places, origin, PLACES_RETURNED) : null;
  } catch (error) {
    console.warn("[aide-bot] 店舗の検索に失敗", error instanceof Error ? error.name : "unknown");
    return null;
  }
}

/** 取れなければ null（「0件」は空の配列）。`origin` は丸めた座標を渡す。 */
export async function searchPlaces(
  query: PlacesQuery,
  origin: Point,
  fetcher: typeof fetch = fetch,
  retryWaitMs = RETRY_WAIT_MS,
): Promise<Place[] | null> {
  const key = JSON.stringify([query.category, query.keyword, origin.latitude, origin.longitude]);
  const cached = cache.get(key);
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.places;
  const current = running.get(key);
  if (current) return current;
  const started = request(query, origin, fetcher, retryWaitMs)
    .then((places) => {
      if (places) {
        cache.set(key, { at: Date.now(), places });
        if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value as string);
      }
      return places;
    })
    .finally(() => running.delete(key));
  running.set(key, started);
  return started;
}
