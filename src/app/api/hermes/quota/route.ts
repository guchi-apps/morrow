import { NextResponse } from "next/server";

import { getCurrentUser } from "@/lib/auth-user";
import { denyUnlessProfileOwner } from "@/lib/hermes/profile-owner";
import { chatgptQuota } from "@/lib/quota/chatgpt-quota";

/** ChatGPTサブスクの残り枠（#1444）。チャット画面のヘッダーのゲージが引く。チャットを使える人（profileの持ち主）だけ。 */

export const dynamic = "force-dynamic";

export async function GET() {
  const denied = await denyUnlessProfileOwner();
  if (denied) return denied;
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "ログインが必要です。" }, { status: 401 });
  return NextResponse.json(await chatgptQuota(user.id), { headers: { "Cache-Control": "no-store" } });
}
