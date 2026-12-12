import { NextResponse } from "next/server";

import { getCurrentUser } from "@/lib/auth-user";
import { readJsonObject } from "@/lib/json-body";
import { PALETTE_COOKIE, isPaletteId } from "@/lib/palette";

/**
 * 配色の保存（#1634）。`{ "palette": "<id>" }`。DBには持たず、Cookieを返すだけ。
 * **画面のJavaScriptではなくここで発行する**——Safari（iOSのPWA・アプリのWebView）は
 * JavaScriptで書いたCookieを7日で消すため。
 */
export async function PUT(request: Request) {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: "ログインが必要です。" }, { status: 401 });
  }

  const body = await readJsonObject(request);
  const palette = body?.palette;
  if (!isPaletteId(palette)) {
    return NextResponse.json({ error: "知らない配色です。" }, { status: 400 });
  }

  const response = NextResponse.json({ palette });
  response.cookies.set(PALETTE_COOKIE, palette, {
    path: "/",
    maxAge: 60 * 60 * 24 * 365,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    httpOnly: true,
  });
  return response;
}
