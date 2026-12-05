import { NextResponse } from "next/server";

import { getCurrentUser } from "@/lib/auth-user";
import { readJsonObject } from "@/lib/json-body";
import { completeTask } from "@/lib/pending/pending";

/** 確認待ちの画面の「完了」（#1421）。利用者が押したタスク1件だけを完了にする。 */

export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "ログインが必要です。" }, { status: 401 });

  const body = await readJsonObject(request);
  const taskId = typeof body?.taskId === "string" ? body.taskId.trim() : "";
  if (taskId === "" || taskId.length > 100) return NextResponse.json({ error: "タスクを指定してください。" }, { status: 400 });

  const result = await completeTask(user.id, taskId);
  return result.ok ? NextResponse.json({ ok: true }) : NextResponse.json({ error: result.message }, { status: 502 });
}
