import { PLACES_FIELD_MASK, buildPlacesRequest, nearest, parsePlaces, placesRadius, type Place, type PlacesQuery, type Point } from "./core.ts";

/**
 * GoogleのPlaces API (New)で近くのお店を引く（#1769）。**送るのは丸めた座標と探す内容だけ。**
 * 結果は覚えない（Googleの規約で保存・キャッシュができない。DB・ログにも残さない）。走っている同じ検索は
 * 1回を共有する。呼ぶたびに課金の対象になるので、取り直さない。
 */

const TIMEOUT_MS = 8_000;

const running = new Map<string, Promise<Place[] | null>>();

async function request(query: PlacesQuery, origin: Point, key: string, fetcher: typeof fetch, now: Date): Promise<Place[] | null> {
  try {
    const { url, body } = buildPlacesRequest(query, origin);
    const response = await fetcher(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Goog-Api-Key": key, "X-Goog-FieldMask": PLACES_FIELD_MASK },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) {
      console.warn(`[aide-bot] 店舗の検索に失敗（HTTP ${response.status}）`);
      return null;
    }
    const places = parsePlaces(await response.json(), now);
    if (!places) {
      console.warn("[aide-bot] 店舗の検索の応答を読めなかった");
      return null;
    }
    // Text Searchは矩形で絞るので、四隅の半径より遠い分を落とす
    const radius = placesRadius(query);
    return nearest(places, origin, places.length).filter((place) => place.distanceM <= radius);
  } catch (error) {
    console.warn("[aide-bot] 店舗の検索に失敗", error instanceof Error ? error.name : "unknown");
    return null;
  }
}

/** 取れなければ null（「0件」は空の配列）。`origin` は丸めた座標を渡す。 */
export async function searchPlaces(
  query: PlacesQuery,
  origin: Point,
  key: string,
  fetcher: typeof fetch = fetch,
  now = new Date(),
): Promise<Place[] | null> {
  const id = JSON.stringify([query.category, query.keyword, origin.latitude, origin.longitude]);
  const current = running.get(id);
  if (current) return current;
  const started = request(query, origin, key, fetcher, now).finally(() => running.delete(id));
  running.set(id, started);
  return started;
}
