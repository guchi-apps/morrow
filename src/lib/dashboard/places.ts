import { homeLocation } from "@/lib/dashboard/aide";

/** 天気ページ（#695）が使う、自宅の地点と1時間ごとの帯の型。 */

/**
 * 1時間ごとの帯の1列（#594）。地点の予報（Open-Meteoの時間別）を出す。
 * 予報が無い時間は `code`〜`pop` がすべてnull。
 */
export type HourCell = {
  date: string;
  hour: number;
  /** 帯の上段に出す場所の名前。隣と同じなら1本にまとめる。 */
  placeLabel: string;
  placeKind: "home" | "away" | "move";
  code: number | null;
  temperature: number | null;
  /** 前日の同じ時刻の気温（#651）。前日の予報が取れなければnull。 */
  yesterday: number | null;
  pop: number | null;
  /** 1時間の降水量（mm）。 */
  precipitation: number | null;
  /** 風速（m/s）と、風が吹いてくる方角（度。#1239）。 */
  windSpeed: number | null;
  windDirection: number | null;
};

/** 天気ページの「自宅」（#695）。地点（AIDEの `location`。#1116から前回値を覚えている）が無ければnull。名前が無ければ「自宅」。 */
export async function dashboardHomePlace(userId: string, now: Date): Promise<{ name: string; latitude: number; longitude: number } | null> {
  const view = await homeLocation(userId, now);
  if (view.status !== "ok") return null;
  const latitude = view.location?.latitude ?? null;
  const longitude = view.location?.longitude ?? null;
  if (latitude === null || longitude === null) return null;
  return { name: view.location?.name ?? "自宅", latitude, longitude };
}
