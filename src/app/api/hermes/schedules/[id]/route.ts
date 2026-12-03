import { NextResponse } from "next/server";

import { getCurrentUser } from "@/lib/auth-user";
import { isHermesProfileOwner, PROFILE_OWNER_ONLY_MESSAGE } from "@/lib/hermes/profile-owner";
import { deleteSchedule, listScheduleViews, updateSchedule } from "@/lib/hermes/schedule-store";
import { readJsonObject } from "@/lib/json-body";

/** 定期実行の編集・オン／オフ・削除（#1363）。Hermes profileの持ち主が、自分の予定だけ。登録はチャットの確認カードから。 */

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

async function owner() {
  const user = await getCurrentUser();
  if (!user) return { user: null, denied: NextResponse.json({ error: "ログインが必要です。" }, { status: 401 }) };
  if (!isHermesProfileOwner(user)) return { user: null, denied: NextResponse.json({ error: PROFILE_OWNER_ONLY_MESSAGE }, { status: 403 }) };
  return { user, denied: null };
}

export async function PATCH(request: Request, context: Context) {
  const { user, denied } = await owner();
  if (!user) return denied;
  const body = await readJsonObject(request);
  if (!body) return NextResponse.json({ error: "指定が正しくありません。" }, { status: 400 });
  const result = await updateSchedule(user.id, (await context.params).id, body);
  if (!result.ok) return NextResponse.json({ error: result.message }, { status: result.status });
  return NextResponse.json({ schedules: await listScheduleViews(user.id) });
}

export async function DELETE(_request: Request, context: Context) {
  const { user, denied } = await owner();
  if (!user) return denied;
  if (!(await deleteSchedule(user.id, (await context.params).id))) return NextResponse.json({ error: "定期実行が見つかりません。" }, { status: 404 });
  return NextResponse.json({ schedules: await listScheduleViews(user.id) });
}
