import { NextResponse } from "next/server";

import { getCurrentUser } from "@/lib/auth-user";
import { db } from "@/lib/db";
import { denyUnlessProfileOwner } from "@/lib/hermes/profile-owner";
import { readJsonObject } from "@/lib/json-body";
import { clearCurrentLocation } from "@/lib/quake/settings";

/**
 * 地震の通知する地点の切り替え（#1703。Hermes profileの持ち主だけ）。
 * `{ home?: boolean, current?: boolean, placeId?: string, notify?: boolean }`。現在地をオフにしたときは保存した位置も消す。
 */

export const dynamic = "force-dynamic";

export async function PATCH(request: Request) {
  const denied = await denyUnlessProfileOwner();
  if (denied) return denied;
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "ログインが必要です。" }, { status: 401 });

  const body = await readJsonObject(request);
  if (!body) return NextResponse.json({ error: "本文はJSONのオブジェクトで指定してください。" }, { status: 400 });

  if (typeof body.placeId === "string") {
    if (typeof body.notify !== "boolean") return NextResponse.json({ error: "notify は真偽値で指定してください。" }, { status: 400 });
    const result = await db.weatherPlace.updateMany({ where: { id: body.placeId, userId: user.id }, data: { quakeNotify: body.notify } });
    if (result.count === 0) return NextResponse.json({ error: "その地点は登録されていません。" }, { status: 404 });
    return NextResponse.json({ ok: true });
  }

  const data: { notifyHome?: boolean; notifyCurrent?: boolean } = {};
  if (typeof body.home === "boolean") data.notifyHome = body.home;
  if (typeof body.current === "boolean") data.notifyCurrent = body.current;
  if (Object.keys(data).length === 0) return NextResponse.json({ error: "変える項目を指定してください。" }, { status: 400 });

  await db.quakeSetting.upsert({ where: { userId: user.id }, create: { userId: user.id, ...data }, update: data });
  if (data.notifyCurrent === false) await clearCurrentLocation(user.id);
  return NextResponse.json({ ok: true });
}
