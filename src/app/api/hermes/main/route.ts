import { NextResponse } from "next/server";

import { getCurrentUser } from "@/lib/auth-user";
import { currentMainSession } from "@/lib/hermes/main-session";
import { isHermesProfileOwner, PROFILE_OWNER_ONLY_MESSAGE } from "@/lib/hermes/profile-owner";

/**
 * 会話1本（#1564）の現行の裏のセッションid。端末ごとの記憶（#929）の代わりに、画面が開いたときの履歴の取得先を
 * サーバーで1つに決める（どの端末でも同じ会話になる）。無ければ `sessionId: null`（最初の発言で作られる）。
 * 区切り（日付・間・入力量）の判定は送信時（`POST /api/hermes/turns` の `main: true`）で、ここでは行わない。
 */

export const dynamic = "force-dynamic";

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "ログインが必要です。" }, { status: 401 });
  if (!isHermesProfileOwner(user)) return NextResponse.json({ error: PROFILE_OWNER_ONLY_MESSAGE }, { status: 403 });
  const current = await currentMainSession(user.id);
  return NextResponse.json({ sessionId: current?.sessionId ?? null });
}
