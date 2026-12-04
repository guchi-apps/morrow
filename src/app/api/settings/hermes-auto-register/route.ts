import { NextResponse } from "next/server";

import { db } from "@/lib/db";
import { profileOwnerUser } from "@/lib/hermes/profile-owner";
import { readJsonObject } from "@/lib/json-body";

/** Hermesの記憶・スキルの案の自動登録のオン・オフ（#1362）。`{ "enabled": true | false }`。profileの持ち主だけ。 */

export const dynamic = "force-dynamic";

export async function PATCH(request: Request) {
  const user = await profileOwnerUser();
  if (!user) return NextResponse.json({ error: "この操作はHermesのprofileの持ち主だけができます。" }, { status: 403 });

  const body = await readJsonObject(request);
  if (!body || typeof body.enabled !== "boolean") {
    return NextResponse.json({ error: "enabled は真偽値で指定してください。" }, { status: 400 });
  }

  await db.user.update({ where: { id: user.id }, data: { hermesAutoRegister: body.enabled } });
  return NextResponse.json({ ok: true, enabled: body.enabled });
}
