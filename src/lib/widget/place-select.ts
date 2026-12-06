import { isValidCoordinates, roundCoordinate } from "@/lib/weather/rain-check";

/**
 * iOSウィジェットの「地点」の選択（#1491）。DB・ネットワークに触れない純粋な部分（`test/widget.test.ts`）。
 *
 * ウィジェットごとに、iOS標準の「ウィジェットを編集」で現在地・自宅・天気画面で登録した地点（`WeatherPlace`）から選ぶ。
 * 本文の `place` は `"here"`／`"home"`／`"place:<WeatherPlaceのid>"`。Swift側（`ios/MorrowWidget/PlaceIntent.swift`）と揃える。
 */

export const HERE_PLACE = "here";
export const HOME_PLACE = "home";
const PLACE_PREFIX = "place:";

export type WidgetPlaceSelection =
  /** 現在地。位置が無ければ自宅へ落とす（#1482からの動き） */
  | { kind: "here"; point: { latitude: number; longitude: number } | null }
  | { kind: "home" }
  | { kind: "place"; id: string };

/** 登録地点のid（cuid）として受け付ける形。長さと文字だけ見る（持ち主の照合はDBで行う） */
const PLACE_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * 本文から選択を読む。読めない値は null（400）。`place` が無い本文は #1482 の形（位置があれば現在地、無ければ自宅）として読む
 * ——更新前のウィジェットが送ってくるため。
 */
export function parsePlaceSelection(body: Record<string, unknown> | null): WidgetPlaceSelection | null {
  const point =
    body !== null && isValidCoordinates(body.latitude, body.longitude)
      ? { latitude: roundCoordinate(body.latitude as number), longitude: roundCoordinate(body.longitude as number) }
      : null;
  const place = body?.place;
  if (place === undefined || place === null) return point ? { kind: "here", point } : { kind: "home" };
  if (typeof place !== "string") return null;
  if (place === HERE_PLACE) return { kind: "here", point };
  if (place === HOME_PLACE) return { kind: "home" };
  if (place.startsWith(PLACE_PREFIX)) {
    const id = place.slice(PLACE_PREFIX.length);
    return PLACE_ID.test(id) ? { kind: "place", id } : null;
  }
  return null;
}

/** 選択肢の一覧（`GET /api/widget/places`）で返す登録地点のid */
export function placeOptionId(id: string): string {
  return `${PLACE_PREFIX}${id}`;
}
