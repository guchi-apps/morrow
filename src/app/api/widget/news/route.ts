import { NextResponse } from "next/server";

import { widgetNews } from "@/lib/topics";
import { authorizeWidgetRequest, WIDGET_NO_STORE } from "@/lib/widget/auth";
import { widgetOwnerStamp } from "@/lib/widget/token";

/**
 * iOSの「注目のニュース」ウィジェット（#1527）。直近24時間に溜まっている記事の上位だけを返す。
 * **仕入れ（モデルの呼び出し）は起こさない。** 認証はウィジェット用トークン（`authorizeWidgetRequest()`）。
 */

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const auth = await authorizeWidgetRequest(request);
  if ("response" in auth) return auth.response;

  const { fetchedAt, items } = await widgetNews(auth.user.id);
  return NextResponse.json(
    { owner: widgetOwnerStamp(auth.user.id), fetchedAt: fetchedAt?.toISOString() ?? null, items },
    { headers: WIDGET_NO_STORE },
  );
}
