/**
 * チャットの「近くのお店」カード（#1739）のうち、DB・ネットワーク・ブラウザに触れない部分。`test/places.test.ts` が固定する。
 * クライアントのカードからもimportするので、Prisma・外部の呼び出しを持ち込まない。
 *
 * Hermesは `morrow_propose_action` の `tool: "show_places_card"` で**何を探すか**を渡すだけで、現在地も検索結果も受け取らない。
 * 現在地はカードが端末で取り、店はMorrowのサーバーがGoogleのPlaces API (New)から引く（#1769）。
 * **確認待ちの提案ではない**（保存・通知・件数のどれにも入れない）。
 */

export const PLACES_CARD_TOOL = "show_places_card";

/** 一覧と地図に出す件数。 */
export const PLACES_SHOWN = 5;
/** サーバーが返す件数の上限（Places APIの1回の上限。画面は正確な位置で並べ直して絞る）。 */
export const PLACES_RETURNED = 20;
/** 外へ送る座標の小数桁（3桁≒100m）。 */
export const PLACES_COORDINATE_DIGITS = 3;

type Category = {
  label: string;
  radiusM: number;
} & ({ types: string[] } | { text: string });

/** `types` はNearby Search（Places APIの種類名）、`text` は種類の無いものをText Searchで探す。 */
export const PLACE_CATEGORIES = {
  restaurant: { label: "飲食店", radiusM: 1000, types: ["restaurant"] },
  cafe: { label: "カフェ", radiusM: 1000, types: ["cafe", "coffee_shop"] },
  soba: { label: "そば屋", radiusM: 2000, text: "そば屋" },
  udon: { label: "うどん屋", radiusM: 2000, text: "うどん屋" },
  ramen: { label: "ラーメン屋", radiusM: 2000, types: ["ramen_restaurant"] },
  sushi: { label: "寿司屋", radiusM: 2000, types: ["sushi_restaurant"] },
  yakiniku: { label: "焼肉屋", radiusM: 2000, types: ["yakiniku_restaurant"] },
  curry: { label: "カレー屋", radiusM: 2000, text: "カレー屋" },
  izakaya: { label: "居酒屋", radiusM: 1500, types: ["japanese_izakaya_restaurant"] },
  bakery: { label: "パン屋", radiusM: 1500, types: ["bakery"] },
  convenience: { label: "コンビニ", radiusM: 1000, types: ["convenience_store"] },
  supermarket: { label: "スーパー", radiusM: 2000, types: ["supermarket"] },
  drugstore: { label: "ドラッグストア", radiusM: 2000, types: ["drugstore", "pharmacy"] },
} satisfies Record<string, Category>;

export type PlaceCategory = keyof typeof PLACE_CATEGORIES;

export function isPlaceCategory(value: unknown): value is PlaceCategory {
  return typeof value === "string" && Object.hasOwn(PLACE_CATEGORIES, value);
}

/** 何を探すか。`keyword` は分類に無いもの（店名・料理名）で、あれば分類より優先する。 */
export type PlacesQuery = { category: PlaceCategory; keyword: string | null };

const KEYWORD_LIMIT = 20;

/** 検索語へ入れる言葉。制御文字・引用符・記号を落とし、長さを抑える。 */
export function cleanKeyword(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value
    .replace(/[\u0000-\u001f\u007f"'\\^$.*+?()[\]{}|]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, KEYWORD_LIMIT);
  return cleaned === "" ? null : cleaned;
}

export function readPlacesQuery(value: { category?: unknown; keyword?: unknown }): PlacesQuery {
  return { category: isPlaceCategory(value.category) ? value.category : "restaurant", keyword: cleanKeyword(value.keyword) };
}

export function placesLabel(query: PlacesQuery): string {
  return query.keyword ? `「${query.keyword}」` : PLACE_CATEGORIES[query.category].label;
}

export function placesRadius(query: PlacesQuery): number {
  return query.keyword ? 2000 : PLACE_CATEGORIES[query.category].radiusM;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/** ストリームの `tool.start` がお店のカードの呼び出しなら読む。それ以外（ふつうの提案を含む）は null。 */
export function parsePlacesCardEvent(name: unknown, rawArgs: unknown): PlacesQuery | null {
  if (typeof name !== "string" || !/(^|_)morrow_propose_action$/.test(name)) return null;
  const top = asRecord(rawArgs);
  if (!top || top.tool !== PLACES_CARD_TOOL) return null;
  return readPlacesQuery(asRecord(top.args) ?? {});
}

export type Point = { latitude: number; longitude: number };

export function roundForSearch(point: Point): Point {
  const round = (value: number) => Number(value.toFixed(PLACES_COORDINATE_DIGITS));
  return { latitude: round(point.latitude), longitude: round(point.longitude) };
}

export function distanceMeters(from: Point, to: Point): number {
  const rad = Math.PI / 180;
  const dLat = (to.latitude - from.latitude) * rad;
  const dLon = (to.longitude - from.longitude) * rad;
  const a =
    Math.sin(dLat / 2) ** 2 + Math.cos(from.latitude * rad) * Math.cos(to.latitude * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function distanceLabel(meters: number): string {
  return meters < 1000 ? `約${Math.max(10, Math.round(meters / 10) * 10)}m` : `約${(meters / 1000).toFixed(1)}km`;
}

export const PLACES_API = "https://places.googleapis.com/v1/places";
/** 取る項目。営業時間（`currentOpeningHours`）があるので Enterprise SKU。項目を足すと料金が変わりうる。 */
export const PLACES_FIELD_MASK = [
  "places.id",
  "places.displayName",
  "places.location",
  "places.primaryTypeDisplayName",
  "places.currentOpeningHours.weekdayDescriptions",
  "places.attributions",
].join(",");

/** 中心から東西南北へ半径ぶん広げた矩形（Text Searchの `locationRestriction` は矩形だけ）。 */
function rectangle(origin: Point, radiusM: number) {
  const lat = radiusM / 111_320;
  const lon = lat / Math.cos((origin.latitude * Math.PI) / 180);
  return {
    low: { latitude: origin.latitude - lat, longitude: origin.longitude - lon },
    high: { latitude: origin.latitude + lat, longitude: origin.longitude + lon },
  };
}

/** 呼び出し先と本文。店名・料理名（`keyword`）と種類の無い分類はText Search、他はNearby Search。どちらも距離順。 */
export function buildPlacesRequest(query: PlacesQuery, origin: Point): { url: string; body: Record<string, unknown> } {
  const radius = placesRadius(query);
  const category: Category = PLACE_CATEGORIES[query.category];
  const common = { languageCode: "ja", regionCode: "JP", rankPreference: "DISTANCE" };
  if (!query.keyword && "types" in category) {
    return {
      url: `${PLACES_API}:searchNearby`,
      body: {
        ...common,
        includedTypes: category.types,
        maxResultCount: PLACES_RETURNED,
        locationRestriction: { circle: { center: origin, radius } },
      },
    };
  }
  return {
    url: `${PLACES_API}:searchText`,
    body: {
      ...common,
      textQuery: query.keyword ?? ("text" in category ? category.text : category.label),
      pageSize: PLACES_RETURNED,
      locationRestriction: { rectangle: rectangle(origin, radius) },
    },
  };
}

export type Attribution = { provider: string; providerUri: string | null };
export type Place = Point & { id: string; name: string; kind: string; hours: string | null; attributions: Attribution[] };

const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];

/**
 * 曜日ごとの営業時間の文から、今日（日本時間）の分を読む。並び順はロケール次第なので、曜日の名前で選ぶ。
 */
export function todayHoursLabel(descriptions: unknown, now: Date): string | null {
  if (!Array.isArray(descriptions)) return null;
  const day = WEEKDAYS[new Date(now.getTime() + 9 * 3_600_000).getUTCDay()];
  const line = descriptions.find((text): text is string => typeof text === "string" && text.startsWith(`${day}曜`));
  const hours = line?.replace(/^[^:：]*[:：]\s*/, "").trim();
  return hours ? `今日 ${hours.slice(0, 60)}` : null;
}

function textOf(value: unknown): string {
  const text = asRecord(value)?.text;
  return typeof text === "string" ? text.trim() : "";
}

function attributionsOf(value: unknown): Attribution[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const { provider, providerUri } = asRecord(item) ?? {};
    if (typeof provider !== "string" || provider.trim() === "") return [];
    const uri = typeof providerUri === "string" && providerUri.startsWith("https://") ? providerUri : null;
    return [{ provider: provider.trim(), providerUri: uri }];
  });
}

/** Places APIの応答を読む。0件は `places` が無いことがある。形が違えば null（「0件」と混ぜない）。 */
export function parsePlaces(json: unknown, now: Date): Place[] | null {
  const top = asRecord(json);
  if (!top) return null;
  const rows = top.places ?? [];
  if (!Array.isArray(rows)) return null;
  const places: Place[] = [];
  for (const value of rows) {
    const row = asRecord(value);
    const at = row && asRecord(row.location);
    if (!row || !at) continue;
    const { latitude, longitude } = at;
    const name = textOf(row.displayName);
    if (typeof row.id !== "string" || !name || typeof latitude !== "number" || typeof longitude !== "number") continue;
    places.push({
      id: row.id,
      name: name.slice(0, 60),
      kind: textOf(row.primaryTypeDisplayName) || "お店",
      latitude,
      longitude,
      hours: todayHoursLabel(asRecord(row.currentOpeningHours)?.weekdayDescriptions, now),
      attributions: attributionsOf(row.attributions),
    });
  }
  // 要素があるのに1件も読めないのは、応答の形が変わった
  return rows.length > 0 && places.length === 0 ? null : places;
}

export function nearest(places: Place[], origin: Point, limit: number): (Place & { distanceM: number })[] {
  return places
    .map((place) => ({ ...place, distanceM: distanceMeters(origin, place) }))
    .sort((a, b) => a.distanceM - b.distanceM)
    .slice(0, limit);
}

/** 経路を調べるリンク（目的地の座標とお店のidを渡す。出発地は開いた地図が決める）。 */
export function directionsUrl(place: Point & { id: string }): string {
  return `https://www.google.com/maps/dir/?api=1&destination=${place.latitude},${place.longitude}&destination_place_id=${encodeURIComponent(place.id)}`;
}
