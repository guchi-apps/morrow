import { NextResponse } from "next/server";

import { listWeatherPlaces } from "@/lib/weather/places-store";
import { authorizeWidgetRequest, WIDGET_NO_STORE } from "@/lib/widget/auth";
import { placeOptionId } from "@/lib/widget/place-select";

/**
 * iOSウィジェットの「地点」の選択肢（#1491）。天気画面で登録した地点（`WeatherPlace`）のidと名前だけを返す。
 * 現在地・自宅はウィジェット側が固定で足す。認証はウィジェット用トークン（`authorizeWidgetRequest()`）。座標は返さない
 * （天気の取得のたびにサーバーがidから引く）。
 */

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const auth = await authorizeWidgetRequest(request);
  if ("response" in auth) return auth.response;

  const places = await listWeatherPlaces(auth.user.id);
  return NextResponse.json(
    { places: places.map((place) => ({ id: placeOptionId(place.id), name: place.name })) },
    { headers: WIDGET_NO_STORE },
  );
}
