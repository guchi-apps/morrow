import { NextResponse } from "next/server";

import { getCurrentUser } from "@/lib/auth-user";
import { isHermesProfileOwner, PROFILE_OWNER_ONLY_MESSAGE } from "@/lib/hermes/profile-owner";
import { readJsonObject } from "@/lib/json-body";
import { cancelWebTask, confirmWebTask, getWebTask } from "@/lib/web-task/store";

/**
 * ウェブの読み取り依頼1件（#1574）。`GET` は状態と答え、`POST` は確認カードの操作
 * （`{action:"open", url}`＝カードに出たURLを開く／`{action:"cancel"}`）。
 */

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

async function owner() {
  const user = await getCurrentUser();
  if (!user) return { error: NextResponse.json({ error: "ログインが必要です。" }, { status: 401 }) };
  if (!isHermesProfileOwner(user)) return { error: NextResponse.json({ error: PROFILE_OWNER_ONLY_MESSAGE }, { status: 403 }) };
  return { user };
}

export async function GET(_request: Request, context: Context) {
  const { user, error } = await owner();
  if (error) return error;
  const view = await getWebTask(user.id, (await context.params).id);
  return view ? NextResponse.json({ task: view }) : NextResponse.json({ error: "依頼が見つかりません。" }, { status: 404 });
}

export async function POST(request: Request, context: Context) {
  const { user, error } = await owner();
  if (error) return error;
  const body = await readJsonObject(request);
  const { id } = await context.params;
  const result =
    body?.action === "open" && typeof body.url === "string"
      ? await confirmWebTask(user.id, id, body.url)
      : body?.action === "cancel"
        ? await cancelWebTask(user.id, id)
        : null;
  if (!result) return NextResponse.json({ error: "操作を指定できませんでした。" }, { status: 400 });
  if (!result.ok) return NextResponse.json({ error: result.message }, { status: result.status });
  return NextResponse.json({ task: result.view });
}
