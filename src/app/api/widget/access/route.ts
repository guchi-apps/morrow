import { NextResponse } from "next/server";

import { authorizeWidgetRequest, WIDGET_NO_STORE } from "@/lib/widget/auth";
import { widgetOwnerStamp } from "@/lib/widget/token";

export const dynamic = "force-dynamic";

// 返信本文は端末にだけ置き、表示のたびに現在の利用許可と所有者を確認する。
export async function GET(request: Request) {
  const auth = await authorizeWidgetRequest(request);
  if ("response" in auth) return auth.response;
  return NextResponse.json({ owner: widgetOwnerStamp(auth.user.id) }, { headers: WIDGET_NO_STORE });
}
