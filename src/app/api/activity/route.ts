import { NextResponse } from "next/server";

import { parseActivityAction } from "@/lib/activity/core";
import { activityStatus, runActivityAction } from "@/lib/activity/server";
import { getCurrentUser } from "@/lib/auth-user";
import { isHermesProfileOwner, PROFILE_OWNER_ONLY_MESSAGE } from "@/lib/hermes/profile-owner";
import { readJsonObject } from "@/lib/json-body";

/**
 * チャットの活動記録カード（#1466）の口。GETはいまの状態、POSTは利用者が押した開始・終了の1件。
 * AIDEのトークンは利用者を区別しないので、チャットと同じくprofileの持ち主だけに開く。
 */

export const dynamic = "force-dynamic";

async function owner() {
  const user = await getCurrentUser();
  if (!user) return { error: NextResponse.json({ error: "ログインが必要です。" }, { status: 401 }) };
  if (!isHermesProfileOwner(user)) return { error: NextResponse.json({ error: PROFILE_OWNER_ONLY_MESSAGE }, { status: 403 }) };
  return { user };
}

export async function GET() {
  const { user, error } = await owner();
  if (error) return error;
  const result = await activityStatus(user.id);
  return result.ok ? NextResponse.json(result.status) : NextResponse.json({ error: result.message }, { status: 502 });
}

export async function POST(request: Request) {
  const { user, error } = await owner();
  if (error) return error;
  const input = parseActivityAction(await readJsonObject(request));
  if (!input) return NextResponse.json({ error: "操作を指定してください。" }, { status: 400 });
  const outcome = await runActivityAction(user.id, input);
  return outcome.ok
    ? NextResponse.json({ ok: true, message: outcome.message })
    : NextResponse.json({ error: outcome.message, unknown: outcome.unknown }, { status: 502 });
}
