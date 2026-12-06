import { NextResponse } from "next/server";

import { decideAccess, isAccessUnavailable } from "@/lib/access/client";
import { dashboardHomePlace } from "@/lib/dashboard/places";
import { db } from "@/lib/db";
import { readJsonObject } from "@/lib/json-body";
import { forecastWithTimeAt } from "@/lib/weather/open-meteo";
import { municipalityAt } from "@/lib/weather/geocode";
import { isValidCoordinates, roundCoordinate } from "@/lib/weather/rain-check";
import { warningsAt } from "@/lib/weather/warnings";
import { verifyWidgetToken, widgetOwnerStamp } from "@/lib/widget/token";
import { buildWidgetWeather, toWidgetWarnings, type WidgetWarnings } from "@/lib/widget/weather-core";

/**
 * iOSウィジェットへ今の天気をまとめて返す（#1482）。認証は `Authorization: Bearer <ウィジェット用トークン>`
 * （`src/lib/widget/token.ts`。`/api/*` はmiddlewareが素通しにするので、ここで判定する）。
 *
 * 本文 `{ latitude, longitude }` が現在地。**位置はクエリではなく本文で受け**（アクセスログに残さない）、小数2桁に丸めて使い、DB・ログに残さない。
 * 本文が空・位置が無ければ自宅（AIDEの地点）の天気を返す（位置情報が使えないとき）。
 *
 * 状態: 401＝トークン不正・期限切れ・利用者なし／403＝許可されていない／503＝許可を確認できなかった（拒否ではない。#537）／
 * 404＝自宅の地点が無い／502＝予報を取れなかった。ウィジェットは401・403で控えを捨て、503・502・通信失敗では控えを使う。
 */

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

export async function POST(request: Request) {
  const bearer = request.headers.get("authorization");
  const token = bearer?.startsWith("Bearer ") ? bearer.slice("Bearer ".length) : "";
  const verified = token ? verifyWidgetToken(token) : null;
  if (!verified) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401, headers: NO_STORE });
  }

  const user = await db.user.findUnique({ where: { id: verified.userId } });
  if (!user?.email) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401, headers: NO_STORE });
  }
  // 許可の取り消しは毎回ここで効く。「確認できなかった」は拒否と分ける（取り消しと取り違えて控えを消さない）
  const decision = await decideAccess({ sub: user.supabaseUserId, email: user.email, emailVerified: true });
  if (isAccessUnavailable(decision)) {
    return NextResponse.json({ error: "access_unavailable" }, { status: 503, headers: NO_STORE });
  }
  if (!decision.allowed) {
    return NextResponse.json({ error: "forbidden" }, { status: 403, headers: NO_STORE });
  }

  const body = await readJsonObject(request);
  const hasPoint = body !== null && isValidCoordinates(body.latitude, body.longitude);
  const now = Date.now();

  let point: { latitude: number; longitude: number };
  let place: { name: string; kind: "here" | "home" };
  if (hasPoint) {
    point = { latitude: roundCoordinate(body.latitude as number), longitude: roundCoordinate(body.longitude as number) };
    const name = await municipalityAt(point).catch(() => null);
    place = { name: name ?? "現在地", kind: "here" };
  } else {
    const home = await dashboardHomePlace(user.id, new Date(now));
    if (!home) return NextResponse.json({ error: "no_place" }, { status: 404, headers: NO_STORE });
    point = { latitude: roundCoordinate(home.latitude), longitude: roundCoordinate(home.longitude) };
    place = { name: home.name, kind: "home" };
  }

  const owner = widgetOwnerStamp(user.id);
  const [fetched, warnings] = await Promise.all([
    forecastWithTimeAt(point).catch(() => null),
    warningsAt(point).then((result): WidgetWarnings => (result.status === "ok" ? toWidgetWarnings(result.warnings) : { status: result.status })),
  ]);
  const weather = fetched && owner ? buildWidgetWeather({ owner, place, forecast: fetched.forecast, fetchedAt: fetched.fetchedAt, now, warnings }) : null;
  if (!weather) {
    return NextResponse.json({ error: "forecast_unavailable" }, { status: 502, headers: NO_STORE });
  }
  return NextResponse.json(weather, { headers: NO_STORE });
}
