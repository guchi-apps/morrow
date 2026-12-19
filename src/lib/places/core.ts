/**
 * チャットの「近くのお店」カード（#1739）のうち、DB・ネットワーク・ブラウザに触れない部分。`test/places.test.ts` が固定する。
 * クライアントのカードからもimportするので、Prisma・外部の呼び出しを持ち込まない。
 *
 * Hermesは `morrow_propose_action` の `tool: "show_places_card"` で**何を探すか**を渡すだけで、現在地も検索結果も受け取らない。
 * 現在地はカードが端末で取り、店はMorrowのサーバーがOpenStreetMap（Overpass API）から引く。
 * **確認待ちの提案ではない**（保存・通知・件数のどれにも入れない）。
 */

export const PLACES_CARD_TOOL = "show_places_card";

/** 一覧と地図に出す件数。 */
export const PLACES_SHOWN = 5;
/** サーバーが返す件数の上限（丸めた位置から近い順。画面は正確な位置で並べ直して絞る）。 */
export const PLACES_RETURNED = 30;
/** 外へ送る座標の小数桁（3桁≒100m）。 */
export const PLACES_COORDINATE_DIGITS = 3;

const FOOD = '["amenity"~"^(restaurant|fast_food|cafe)$"]';
const DINING = '["amenity"~"^(restaurant|fast_food)$"]';

type Category = {
  label: string;
  radiusM: number;
  /** Overpassの絞り込み（和集合）。 */
  filters: string[];
};

function cuisine(label: string, value: string, name: string): Category {
  return { label, radiusM: 2000, filters: [`${DINING}["cuisine"~"${value}"]`, `${DINING}["name"~"${name}"]`] };
}

export const PLACE_CATEGORIES = {
  restaurant: { label: "飲食店", radiusM: 1000, filters: [DINING] },
  cafe: { label: "カフェ", radiusM: 1000, filters: ['["amenity"="cafe"]'] },
  soba: cuisine("そば屋", "soba", "そば|蕎麦"),
  udon: cuisine("うどん屋", "udon", "うどん|饂飩"),
  ramen: cuisine("ラーメン屋", "ramen", "ラーメン|らーめん|拉麺|中華そば"),
  sushi: cuisine("寿司屋", "sushi", "寿司|鮨|すし"),
  yakiniku: cuisine("焼肉屋", "yakiniku|barbecue", "焼肉|焼き肉"),
  curry: cuisine("カレー屋", "curry|indian", "カレー"),
  izakaya: { label: "居酒屋", radiusM: 1500, filters: ['["amenity"~"^(bar|pub)$"]', `${DINING}["name"~"居酒屋|酒場"]`] },
  bakery: { label: "パン屋", radiusM: 1500, filters: ['["shop"="bakery"]'] },
  convenience: { label: "コンビニ", radiusM: 1000, filters: ['["shop"="convenience"]'] },
  supermarket: { label: "スーパー", radiusM: 2000, filters: ['["shop"="supermarket"]'] },
  drugstore: { label: "ドラッグストア", radiusM: 2000, filters: ['["shop"="chemist"]', '["amenity"="pharmacy"]'] },
} satisfies Record<string, Category>;

export type PlaceCategory = keyof typeof PLACE_CATEGORIES;

export function isPlaceCategory(value: unknown): value is PlaceCategory {
  return typeof value === "string" && Object.hasOwn(PLACE_CATEGORIES, value);
}

/** 何を探すか。`keyword` は分類に無いもの（店名・料理名）で、あれば分類より優先する。 */
export type PlacesQuery = { category: PlaceCategory; keyword: string | null };

const KEYWORD_LIMIT = 20;

/** Overpassの文字列・正規表現へそのまま入れられない文字（引用符・逆斜線・記号）を落とす。 */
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

export function buildOverpassQuery(query: PlacesQuery, origin: Point): string {
  const filters = query.keyword
    ? [`${FOOD}["name"~"${query.keyword}",i]`, `["shop"]["name"~"${query.keyword}",i]`]
    : PLACE_CATEGORIES[query.category].filters;
  const around = `(around:${placesRadius(query)},${origin.latitude},${origin.longitude})`;
  // 件数で切らない。Overpassの出力は距離順ではないので、切ると近い店が落ちる（量は `maxsize` が抑える。#1753）
  return `[out:json][timeout:50][maxsize:33554432];(${filters.map((filter) => `nwr${around}${filter};`).join("")});out center tags;`;
}

export type Place = Point & { id: string; name: string; kind: string; hours: string | null };

const KIND_LABELS: Record<string, string> = {
  soba: "そば",
  udon: "うどん",
  ramen: "ラーメン",
  sushi: "寿司",
  japanese: "和食",
  chinese: "中華",
  italian: "イタリアン",
  french: "フレンチ",
  indian: "インド料理",
  curry: "カレー",
  burger: "ハンバーガー",
  coffee_shop: "コーヒー",
  yakiniku: "焼肉",
  yakitori: "焼き鳥",
  tempura: "天ぷら",
  tonkatsu: "とんかつ",
  noodle: "麺類",
  restaurant: "レストラン",
  fast_food: "ファストフード",
  cafe: "カフェ",
  bar: "バー",
  pub: "居酒屋・パブ",
  bakery: "パン",
  convenience: "コンビニ",
  supermarket: "スーパー",
  chemist: "ドラッグストア",
  pharmacy: "薬局",
};

function kindOf(tags: Record<string, unknown>): string {
  const values = typeof tags.cuisine === "string" ? tags.cuisine.split(";") : [];
  const labels = values.map((value) => KIND_LABELS[value.trim()]).filter((label): label is string => Boolean(label));
  if (labels.length > 0) return labels.slice(0, 2).join("・");
  const base = typeof tags.amenity === "string" ? tags.amenity : typeof tags.shop === "string" ? tags.shop : "";
  return KIND_LABELS[base] ?? "お店";
}

const DAYS: Record<string, string> = { Mo: "月", Tu: "火", We: "水", Th: "木", Fr: "金", Sa: "土", Su: "日", PH: "祝" };

/** OSMの `opening_hours` の曜日と休みだけを読み替える（形は崩さない）。 */
export function openingHoursLabel(value: unknown): string | null {
  if (typeof value !== "string" || value.trim() === "") return null;
  if (value.trim() === "24/7") return "24時間営業";
  return value
    .trim()
    .slice(0, 80)
    .replace(/\b(Mo|Tu|We|Th|Fr|Sa|Su|PH)\b/g, (day) => DAYS[day])
    .replace(/\b(off|closed)\b/g, "休み")
    .replace(/-/g, "〜");
}

/** Overpassの応答を読む。形が違えば null（「0件」と混ぜない）。名前の無い店は出さない。 */
export function parseOverpass(json: unknown, query: PlacesQuery): Place[] | null {
  const top = asRecord(json);
  if (!top || !Array.isArray(top.elements)) return null;
  // 時間切れ・容量超過は200の `remark` で返り、要素が欠ける
  if (typeof top.remark === "string" && /runtime error/i.test(top.remark)) return null;
  const places = new Map<string, Place>();
  for (const element of top.elements) {
    const row = asRecord(element);
    const tags = row && asRecord(row.tags);
    if (!row || !tags) continue;
    const at = asRecord(row.center) ?? row;
    const { lat, lon } = at as { lat?: unknown; lon?: unknown };
    if (typeof lat !== "number" || typeof lon !== "number") continue;
    const name = [tags["name:ja"], tags.name].find((value) => typeof value === "string" && value.trim() !== "");
    if (typeof name !== "string") continue;
    // 「中華そば」「焼きそば」の店は、そばの指定が無ければそば屋に数えない
    if (!query.keyword && query.category === "soba" && /中華そば|焼きそば|油そば|まぜそば/.test(name)) {
      if (!String(tags.cuisine ?? "").includes("soba")) continue;
    }
    const id = `${String(row.type)}/${String(row.id)}`;
    places.set(id, {
      id,
      name: name.trim().slice(0, 60),
      kind: kindOf(tags),
      latitude: lat,
      longitude: lon,
      hours: openingHoursLabel(tags.opening_hours),
    });
  }
  return [...places.values()];
}

export function nearest(places: Place[], origin: Point, limit: number): (Place & { distanceM: number })[] {
  return places
    .map((place) => ({ ...place, distanceM: distanceMeters(origin, place) }))
    .sort((a, b) => a.distanceM - b.distanceM)
    .slice(0, limit);
}

/** Webメルカトルの画素座標（タイル1枚256px）。 */
export function worldPixel(point: Point, zoom: number): { x: number; y: number } {
  const world = 2 ** zoom * 256;
  const sin = Math.sin((point.latitude * Math.PI) / 180);
  return { x: ((point.longitude + 180) / 360) * world, y: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * world };
}

const MIN_ZOOM = 12;
const MAX_ZOOM = 17;
const PIN_MARGIN = 40;

/** 全部の点が枠に入るいちばん大きいズームと中心。 */
export function fitMap(points: Point[], width: number, height: number): { zoom: number; center: Point } {
  const lats = points.map((point) => point.latitude);
  const lons = points.map((point) => point.longitude);
  const center = {
    latitude: (Math.min(...lats) + Math.max(...lats)) / 2,
    longitude: (Math.min(...lons) + Math.max(...lons)) / 2,
  };
  for (let zoom = MAX_ZOOM; zoom > MIN_ZOOM; zoom--) {
    const middle = worldPixel(center, zoom);
    const fits = points.every((point) => {
      const at = worldPixel(point, zoom);
      return Math.abs(at.x - middle.x) <= width / 2 - PIN_MARGIN / 2 && Math.abs(at.y - middle.y) <= height / 2 - PIN_MARGIN;
    });
    if (fits) return { zoom, center };
  }
  return { zoom: MIN_ZOOM, center };
}

/** 経路を調べるリンク（目的地の座標だけを渡す。出発地は開いた地図が決める）。 */
export function directionsUrl(place: Point): string {
  return `https://www.google.com/maps/dir/?api=1&destination=${place.latitude},${place.longitude}`;
}
