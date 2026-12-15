import { NextResponse } from "next/server";

import { getCurrentUser } from "@/lib/auth-user";
import { denyUnlessProfileOwner } from "@/lib/hermes/profile-owner";
import { readJsonObject } from "@/lib/json-body";
import { clearCurrentLocation, quakeSettingView, saveCurrentLocation } from "@/lib/quake/settings";

/**
 * 地震の通知に使う「最後の現在地」（#1703。Hermes profileの持ち主だけ）。アプリを開いたとき、位置の許可が済んでいれば画面が1回送る。
 * **1件だけ・約1km単位に丸めて・24時間で消す。** 現在地の通知をオフにしている間は保存しない。位置はログに出さない。
 */

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const denied = await denyUnlessProfileOwner();
  if (denied) return denied;
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "ログインが必要です。" }, { status: 401 });

  const body = await readJsonObject(request);
  const latitude = Number(body?.latitude);
  const longitude = Number(body?.longitude);
  if (!body || !Number.isFinite(latitude) || !Number.isFinite(longitude)) return NextResponse.json({ error: "latitude・longitude を数値で指定してください。" }, { status: 400 });

  if (!(await quakeSettingView(user.id)).notifyCurrent) return NextResponse.json({ ok: true, saved: false });
  const saved = await saveCurrentLocation(user.id, latitude, longitude);
  return saved ? NextResponse.json({ ok: true, saved: true }) : NextResponse.json({ error: "座標が範囲外です。" }, { status: 400 });
}

export async function DELETE() {
  const denied = await denyUnlessProfileOwner();
  if (denied) return denied;
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "ログインが必要です。" }, { status: 401 });
  await clearCurrentLocation(user.id);
  return NextResponse.json({ ok: true });
}
