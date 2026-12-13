import { NextResponse } from "next/server";

import { getCurrentUser } from "@/lib/auth-user";
import { mainSessionStatus, requestMainRoll } from "@/lib/hermes/main-session";
import { isHermesProfileOwner, PROFILE_OWNER_ONLY_MESSAGE } from "@/lib/hermes/profile-owner";

/**
 * 裏のHermesセッションを手動で区切る（#1663。設定の「一般」）。GETは状態、POSTは次の送信で区切る印を付ける。
 * 指示文（SOUL.md）と記憶はセッションの開始時に固定されるので、反映を次の返答から効かせたいときに使う。
 */

export const dynamic = "force-dynamic";
/** 送信の準備（区切りの要約）が終わるのを待つことがある。 */
export const maxDuration = 120;

async function owner() {
  const user = await getCurrentUser();
  if (!user) return { error: NextResponse.json({ error: "ログインが必要です。" }, { status: 401 }) };
  if (!isHermesProfileOwner(user)) return { error: NextResponse.json({ error: PROFILE_OWNER_ONLY_MESSAGE }, { status: 403 }) };
  return { user };
}

export async function GET() {
  const { user, error } = await owner();
  if (!user) return error;
  return NextResponse.json(await mainSessionStatus(user.id));
}

export async function POST() {
  const { user, error } = await owner();
  if (!user) return error;
  const status = await requestMainRoll(user.id);
  return NextResponse.json(status, { status: status.state === "busy" ? 409 : 200 });
}
