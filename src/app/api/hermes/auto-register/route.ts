import { NextResponse } from "next/server";

import { getCurrentUser } from "@/lib/auth-user";
import { waitForAutoRegister } from "@/lib/hermes/auto-approve";
import { denyUnlessProfileOwner } from "@/lib/hermes/profile-owner";

/**
 * 走っている自動登録の終わりを待って返す（#1374。記憶・スキルの画面が、先に出した一覧を取り直すための合図）。
 * ここからは自動登録を始めない。
 */

export const dynamic = "force-dynamic";

export async function GET() {
  const denied = await denyUnlessProfileOwner();
  if (denied) return denied;

  const user = await getCurrentUser();
  if (user) await waitForAutoRegister(user.id);
  return NextResponse.json({ done: true });
}
