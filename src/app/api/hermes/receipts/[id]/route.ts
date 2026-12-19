import { NextResponse } from "next/server";

import { getCurrentUser } from "@/lib/auth-user";
import { isHermesProfileOwner, PROFILE_OWNER_ONLY_MESSAGE } from "@/lib/hermes/profile-owner";
import { isSendId, readReceipt } from "@/lib/hermes/send-receipt";

/** 送信の受付状況（#1763）。通信が切れた画面が、指示が届いたかを確かめる。自分の送信だけが引ける。 */
export const dynamic = "force-dynamic";

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "ログインが必要です。" }, { status: 401 });
  if (!isHermesProfileOwner(user)) return NextResponse.json({ error: PROFILE_OWNER_ONLY_MESSAGE }, { status: 403 });
  const { id } = await context.params;
  if (!isSendId(id)) return NextResponse.json({ error: "送信を指定できませんでした。" }, { status: 400 });
  return NextResponse.json(readReceipt(user.id, id), { headers: { "cache-control": "no-store" } });
}
