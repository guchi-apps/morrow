import { NextResponse } from "next/server";

import { getCurrentUser } from "@/lib/auth-user";
import { SESSION_ID_PATTERN } from "@/lib/hermes/contract";
import { isHermesProfileOwner, PROFILE_OWNER_ONLY_MESSAGE } from "@/lib/hermes/profile-owner";
import { listWebTaskIds } from "@/lib/web-task/store";

/** その会話のウェブの読み取り依頼（#1574）。再読み込み・通知から開いた画面がカードを戻すのに使う。 */

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "ログインが必要です。" }, { status: 401 });
  if (!isHermesProfileOwner(user)) return NextResponse.json({ error: PROFILE_OWNER_ONLY_MESSAGE }, { status: 403 });
  const sessionId = new URL(request.url).searchParams.get("session") ?? "";
  if (!SESSION_ID_PATTERN.test(sessionId)) return NextResponse.json({ error: "会話を指定できませんでした。" }, { status: 400 });
  return NextResponse.json({ ids: await listWebTaskIds(user.id, sessionId) });
}
