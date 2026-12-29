import { NextResponse } from "next/server";

import { getCurrentUser } from "@/lib/auth-user";
import { dashboardHomePlace } from "@/lib/dashboard/places";
import { readJsonObject } from "@/lib/json-body";
import { readPlacesQuery, roundForSearch, type Point } from "@/lib/places/core";
import { searchPlaces } from "@/lib/places/fetch";
import { takePlacesSlot } from "@/lib/places/limit";
import { isValidCoordinates } from "@/lib/weather/rain-check";

/**
 * チャットの「近くのお店」カード（#1739）の検索口。本文は `{ category, keyword, latitude, longitude }` か
 * `{ category, keyword, home: true }`（現在地が使えないときの自宅の周辺）。
 * **位置は本文で受け**（アクセスログに残さない）、丸めてから外へ送り、DB・ログに残さない。
 * ログイン必須（`/api/*` はmiddlewareが素通しなので自分で見る）。
 * 応答の `mapKey` は、カードがGoogleの地図を出すための公開鍵（#1769）。
 */

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "login_required" }, { status: 401 });

  const body = await readJsonObject(request);
  if (!body) return NextResponse.json({ error: "bad_request" }, { status: 400 });

  let origin: Point;
  if (body.home === true) {
    const home = await dashboardHomePlace(user.id, new Date());
    if (!home) return NextResponse.json({ error: "no_home" }, { status: 404 });
    origin = { latitude: home.latitude, longitude: home.longitude };
  } else {
    const { latitude, longitude } = body;
    if (!isValidCoordinates(latitude, longitude)) return NextResponse.json({ error: "bad_request" }, { status: 400 });
    origin = { latitude, longitude: longitude as number };
  }

  const key = process.env.GOOGLE_PLACES_API_KEY;
  if (!key) {
    console.warn("[aide-bot] GOOGLE_PLACES_API_KEY が未設定のため、店舗の検索ができない");
    return NextResponse.json({ error: "unavailable" }, { status: 503 });
  }
  if (!takePlacesSlot(user.id, Date.now())) return NextResponse.json({ error: "rate_limited" }, { status: 429 });
  const rounded = roundForSearch(origin);
  const places = await searchPlaces(readPlacesQuery(body), rounded, key);
  if (!places) return NextResponse.json({ error: "unavailable" }, { status: 502 });
  // 地図用の鍵はブラウザに渡す前提の公開鍵（本番URLのリファラと Maps JavaScript API に制限する）。無ければ一覧だけ出す
  return NextResponse.json({ origin: rounded, places, mapKey: process.env.GOOGLE_MAPS_BROWSER_KEY || null });
}
