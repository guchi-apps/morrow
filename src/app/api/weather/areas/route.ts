import { NextResponse } from "next/server";

import { getCurrentUser } from "@/lib/auth-user";
import { dashboardHomePlace } from "@/lib/dashboard/places";
import { municipalitiesOf, type RegisteredSpot } from "@/lib/weather/area-picker";
import { municipalityEntries, prefectureOfPoint, searchMunicipalities } from "@/lib/weather/geocode";
import { weatherHref } from "@/lib/weather/place-input";
import { listWeatherPlaces } from "@/lib/weather/places-store";

/**
 * 天気ページの「エリアから選ぶ」モーダル（#1310）の口。ログイン必須（`/api/*` はmiddlewareが素通しなので自分で見る）。
 *
 * - `GET` … 市町村の一覧と、登録済みの地点（自宅を含む）の都道府県
 * - `GET ?pref=<コード>&city=<市町村名>` … その市町村の天気を開くパス
 */

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "ログインが必要です。" }, { status: 401 });

  const params = new URL(request.url).searchParams;
  const city = (params.get("city") ?? "").slice(0, 30);

  let entries;
  try {
    entries = await municipalityEntries();
  } catch {
    return NextResponse.json({ error: "市町村の一覧を取得できませんでした。" }, { status: 502 });
  }

  if (city) {
    const entry = municipalitiesOf(Number(params.get("pref")), entries).find((item) => item.name === city);
    const found = entry ? await searchMunicipalities(`${entry.prefecture}${entry.name}`).catch(() => []) : [];
    // 同名の市（府中市など）で別の県を拾わないよう、題が選んだ県で始まるものだけを採る
    const hit = entry ? found.find((item) => item.name === city && item.title.startsWith(entry.prefecture)) : undefined;
    if (!hit) return NextResponse.json({ error: "地点を見つけられませんでした。" }, { status: 404 });
    return NextResponse.json({ href: weatherHref({ name: hit.name, latitude: hit.latitude, longitude: hit.longitude }) });
  }

  // 登録済みの表示（#1096）。登録地点（自宅を含む）の座標から都道府県を引く。引けない地点は数えない
  const [home, stored] = await Promise.all([dashboardHomePlace(user.id, new Date()), listWeatherPlaces(user.id)]);
  const found = await Promise.all(
    [...(home ? [home] : []), ...stored].map((place) => prefectureOfPoint(place).catch(() => null)),
  );
  const registered: RegisteredSpot[] = found.filter((spot) => spot !== null);
  return NextResponse.json({ entries, registered });
}
