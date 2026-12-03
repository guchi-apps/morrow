import { NextResponse } from "next/server";

import { getCurrentUser } from "@/lib/auth-user";
import { isHermesProfileOwner, PROFILE_OWNER_ONLY_MESSAGE } from "@/lib/hermes/profile-owner";
import { runScheduleNow } from "@/lib/hermes/schedule";
import { listScheduleViews } from "@/lib/hermes/schedule-store";

/** 定期実行の「今すぐ実行」（#1363）。始まったら返し、結果は通知と会話で受け取る。 */

export const dynamic = "force-dynamic";

export async function POST(_request: Request, context: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "ログインが必要です。" }, { status: 401 });
  if (!isHermesProfileOwner(user)) return NextResponse.json({ error: PROFILE_OWNER_ONLY_MESSAGE }, { status: 403 });

  const result = await runScheduleNow(user.id, (await context.params).id);
  const schedules = await listScheduleViews(user.id);
  if (result.status !== "started") return NextResponse.json({ error: result.message, schedules }, { status: result.status === "busy" ? 429 : 409 });
  return NextResponse.json({ sessionId: result.sessionId, schedules });
}
