import { NextResponse } from "next/server";

import { getCurrentUser } from "@/lib/auth-user";
import { isHermesProfileOwner, PROFILE_OWNER_ONLY_MESSAGE } from "@/lib/hermes/profile-owner";
import { listSubsessions } from "@/lib/subsession/store";

/** 左メニューに並べる分けた会話（#1749）。完了していないものを、最後に話した順に最大5件。題名と確認待ちの件数だけ返す。 */

export const dynamic = "force-dynamic";

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "ログインが必要です。" }, { status: 401 });
  if (!isHermesProfileOwner(user)) return NextResponse.json({ error: PROFILE_OWNER_ONLY_MESSAGE }, { status: 403 });
  return NextResponse.json({ subsessions: await listSubsessions(user.id) });
}
