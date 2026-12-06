import { NextResponse } from "next/server";

import { dashboardHomePlace } from "@/lib/dashboard/places";
import { db } from "@/lib/db";
import { readJsonObject } from "@/lib/json-body";
import { forecastWithTimeAt } from "@/lib/weather/open-meteo";
import { municipalityAt } from "@/lib/weather/geocode";
import { roundCoordinate } from "@/lib/weather/rain-check";
import { warningsAt } from "@/lib/weather/warnings";
import { authorizeWidgetRequest, WIDGET_NO_STORE } from "@/lib/widget/auth";
import { parsePlaceSelection } from "@/lib/widget/place-select";
import { widgetOwnerStamp } from "@/lib/widget/token";
import { buildWidgetWeather, toWidgetWarnings, type WidgetWarnings, type WidgetWeather } from "@/lib/widget/weather-core";

/**
 * iOSウィジェットへ今の天気をまとめて返す（#1482）。認証は `Authorization: Bearer <ウィジェット用トークン>`
 * （`src/lib/widget/auth.ts`。`/api/*` はmiddlewareが素通しにするので、ここで判定する）。
 *
 * 本文 `{ place, latitude, longitude }`。`place` はウィジェットで選んだ地点（#1491。`"here"`／`"home"`／`"place:<id>"`。
 * `place-select.ts`）で、`latitude`・`longitude` は現在地のときだけ送られる。**位置はクエリではなく本文で受け**（アクセスログに残さない）、
 * 小数2桁に丸めて使い、DB・ログに残さない。現在地で位置が無ければ自宅（AIDEの地点）の天気を返す（位置情報が使えないとき）。
 * `place` の無い本文は #1482 の形（位置があれば現在地、無ければ自宅）として読む。
 *
 * 状態: 401＝トークン不正・期限切れ・利用者なし／403＝許可されていない／503＝許可を確認できなかった（拒否ではない。#537）／
 * 400＝選択が読めない／404 `no_place`＝自宅の地点が無い／404 `place_not_found`＝選んだ登録地点が無い（削除された）／
 * 502＝予報を取れなかった。ウィジェットは401・403で控えを捨て、`place_not_found` で選び直しを促し、503・502・通信失敗では控えを使う。
 */

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const auth = await authorizeWidgetRequest(request);
  if ("response" in auth) return auth.response;
  const { user } = auth;

  const selection = parsePlaceSelection(await readJsonObject(request));
  if (!selection) return NextResponse.json({ error: "bad_request" }, { status: 400, headers: WIDGET_NO_STORE });
  const now = Date.now();

  let point: { latitude: number; longitude: number };
  let place: WidgetWeather["place"];
  if (selection.kind === "here" && selection.point) {
    point = selection.point;
    const name = await municipalityAt(point).catch(() => null);
    place = { name: name ?? "現在地", kind: "here", ...point };
  } else if (selection.kind === "place") {
    const stored = await db.weatherPlace.findFirst({
      where: { id: selection.id, userId: user.id },
      select: { name: true, latitude: true, longitude: true },
    });
    if (!stored) return NextResponse.json({ error: "place_not_found" }, { status: 404, headers: WIDGET_NO_STORE });
    point = { latitude: roundCoordinate(stored.latitude), longitude: roundCoordinate(stored.longitude) };
    place = { name: stored.name, kind: "place", ...point };
  } else {
    const home = await dashboardHomePlace(user.id, new Date(now));
    if (!home) return NextResponse.json({ error: "no_place" }, { status: 404, headers: WIDGET_NO_STORE });
    point = { latitude: roundCoordinate(home.latitude), longitude: roundCoordinate(home.longitude) };
    place = { name: home.name, kind: "home", ...point };
  }

  const owner = widgetOwnerStamp(user.id);
  const [fetched, warnings] = await Promise.all([
    forecastWithTimeAt(point).catch(() => null),
    warningsAt(point).then((result): WidgetWarnings => (result.status === "ok" ? toWidgetWarnings(result.warnings) : { status: result.status })),
  ]);
  const weather = fetched && owner ? buildWidgetWeather({ owner, place, forecast: fetched.forecast, fetchedAt: fetched.fetchedAt, now, warnings }) : null;
  if (!weather) {
    return NextResponse.json({ error: "forecast_unavailable" }, { status: 502, headers: WIDGET_NO_STORE });
  }
  return NextResponse.json(weather, { headers: WIDGET_NO_STORE });
}
