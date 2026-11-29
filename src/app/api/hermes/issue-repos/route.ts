import { NextResponse } from "next/server";

import { getCurrentUser } from "@/lib/auth-user";
import { issueReposFor } from "@/lib/hermes/issue-repos";
import { isHermesProfileOwner, PROFILE_OWNER_ONLY_MESSAGE } from "@/lib/hermes/profile-owner";

/** Issueの起票先に選べるリポジトリ（#1311）。チャットの質問カード・確認カードのセレクターが読む。 */

export const dynamic = "force-dynamic";

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "ログインが必要です。" }, { status: 401 });
  if (!isHermesProfileOwner(user)) return NextResponse.json({ error: PROFILE_OWNER_ONLY_MESSAGE }, { status: 403 });

  const result = await issueReposFor(user.id);
  return result.ok ? NextResponse.json({ repos: result.repos }) : NextResponse.json({ error: result.reason }, { status: 502 });
}
