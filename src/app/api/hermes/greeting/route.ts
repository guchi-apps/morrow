import { NextResponse } from "next/server";

import { getCurrentUser } from "@/lib/auth-user";
import { greetingFor } from "@/lib/hermes/greeting";
import { denyUnlessProfileOwner } from "@/lib/hermes/profile-owner";
import { readJsonObject } from "@/lib/json-body";
import { parseChatLocation } from "@/lib/weather/chat-context-core";

/**
 * チャットを開いたときの秘書の声かけ（#1546）。チャットを使える人（profileの持ち主）だけ。
 * 位置は本文の `location`（任意。URLに載せない）で受け、丸めて使うだけで保存しない。本文が無ければ自宅の天気。
 */

export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function POST(request: Request) {
  const denied = await denyUnlessProfileOwner();
  if (denied) return denied;
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "ログインが必要です。" }, { status: 401 });
  const body = await readJsonObject(request);
  const here = parseChatLocation(body?.location);
  return NextResponse.json(await greetingFor(user, here), { headers: { "Cache-Control": "no-store" } });
}
