import { NextResponse } from "next/server";

import { getCurrentUser } from "@/lib/auth-user";
import { SESSION_ID_PATTERN } from "@/lib/hermes/contract";
import { isHermesProfileOwner, PROFILE_OWNER_ONLY_MESSAGE } from "@/lib/hermes/profile-owner";
import { readJsonObject } from "@/lib/json-body";
import { findSubsession, setSubsessionDone } from "@/lib/subsession/store";

/** 分けた会話（#1749）の「完了」／「一覧に戻す」。`{ done: boolean }`。行も会話も消さない。 */

export const dynamic = "force-dynamic";

/** 今の題名。返答の後に付け直されるので（#1783）、開いている画面が取り直す。 */
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "ログインが必要です。" }, { status: 401 });
  if (!isHermesProfileOwner(user)) return NextResponse.json({ error: PROFILE_OWNER_ONLY_MESSAGE }, { status: 403 });

  const { id } = await context.params;
  const row = SESSION_ID_PATTERN.test(id) ? await findSubsession(user.id, id) : null;
  if (!row) return NextResponse.json({ error: "この会話は見つかりません。" }, { status: 404 });
  return NextResponse.json({ title: row.title }, { headers: { "cache-control": "no-store" } });
}

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "ログインが必要です。" }, { status: 401 });
  if (!isHermesProfileOwner(user)) return NextResponse.json({ error: PROFILE_OWNER_ONLY_MESSAGE }, { status: 403 });

  const { id } = await context.params;
  const body = await readJsonObject(request);
  if (!SESSION_ID_PATTERN.test(id) || typeof body?.done !== "boolean") {
    return NextResponse.json({ error: "指定が正しくありません。" }, { status: 400 });
  }
  if (!(await setSubsessionDone(user.id, id, body.done))) return NextResponse.json({ error: "この会話は見つかりません。" }, { status: 404 });
  return NextResponse.json({ done: body.done });
}
