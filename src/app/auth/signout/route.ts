import { NextResponse, type NextRequest } from "next/server";

import { getCurrentUser } from "@/lib/auth-user";
import { clearCurrentLocation } from "@/lib/quake/settings";
import { getRequestOrigin } from "@/lib/request-origin";
import { signOutThisApp } from "@/lib/supabase/sign-out";
import { createClient } from "@/lib/supabase/server";

/**
 * ログアウトする。
 *
 * ログイン（/auth/signin）と同じく、クライアントJSのハイドレーション前でも押せる必要があるため
 * フォームのPOSTで受ける。GETにしないのは、ブラウザやリンクの先読みで意図せず
 * ログアウトさせられることを避けるため。
 */
export async function POST(request: NextRequest) {
  // 地震の通知に使う最後の現在地は、ログアウトで消す（#1703。位置は個人情報）。失敗してもログアウトは止めない
  try {
    const user = await getCurrentUser();
    if (user) await clearCurrentLocation(user.id);
  } catch (error) {
    console.error("[aide-bot] ログアウト時に最後の現在地を消せなかった", error instanceof Error ? error.message : error);
  }

  const supabase = await createClient();

  // このアプリのセッションだけを終わらせる。共有Supabaseの他アプリ・他端末は巻き込まない（#292）。
  const { error } = await signOutThisApp(supabase);
  if (error) {
    console.error("[aide-bot] ログアウトに失敗:", error.message);
  }

  // POSTのリダイレクトは303で返す。既定の307のままだとリダイレクト先へもPOSTされてしまう。
  return NextResponse.redirect(new URL("/login", getRequestOrigin(request)), 303);
}
