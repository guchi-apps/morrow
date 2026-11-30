import { NextResponse } from "next/server";

import { getCurrentUser } from "@/lib/auth-user";
import { paymentMethodNames } from "@/lib/hermes/field-input-core";
import { isHermesProfileOwner, PROFILE_OWNER_ONLY_MESSAGE } from "@/lib/hermes/profile-owner";
import { loadRegisteredSubscriptions } from "@/lib/mail/subscription-match";

/**
 * 確認カードの「支払い方法」の候補（#1326）。Asset Managerの登録済みの定期払いを読むだけで、DBには残さない（#732）。
 */

export const dynamic = "force-dynamic";

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "ログインが必要です。" }, { status: 401 });
  if (!isHermesProfileOwner(user)) return NextResponse.json({ error: PROFILE_OWNER_ONLY_MESSAGE }, { status: 403 });

  const registered = await loadRegisteredSubscriptions(user.id);
  if (!registered) return NextResponse.json({ error: "Asset Managerの一覧を取得できませんでした。" }, { status: 502 });
  const methods = paymentMethodNames(registered);
  return methods.length > 0 ? NextResponse.json({ methods }) : NextResponse.json({ error: "登録済みの支払い方法がありません。" }, { status: 404 });
}
