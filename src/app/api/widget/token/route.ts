import { NextResponse } from "next/server";

import { getCurrentUser } from "@/lib/auth-user";
import { issueWidgetToken, widgetOwnerStamp } from "@/lib/widget/token";

/**
 * iOSウィジェット用のトークンを発行する（#1482）。呼ぶのはアプリ（殻）がWKWebViewの中で行う `fetch`（ログインCookieが届く側）。
 * アプリを開くたびに発行し直し、キーチェーンの共有グループへ置く。トークンで呼べるのは天気の取得だけ（`src/lib/widget/token.ts`）。
 * `/api/*` はmiddlewareが素通しにするので、ログイン判定はここで行う。
 */

export const dynamic = "force-dynamic";

export async function POST() {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: "ログインが必要です。" }, { status: 401 });
  }

  const issued = issueWidgetToken(user.id);
  const owner = widgetOwnerStamp(user.id);
  if (!issued || !owner) {
    return NextResponse.json({ error: "ウィジェットに必要な設定がサーバー側にありません。" }, { status: 503 });
  }

  return NextResponse.json({ token: issued.token, owner, expiresAt: issued.expiresAt }, { headers: { "Cache-Control": "no-store" } });
}
