import { NextResponse } from "next/server";

import { getCurrentUser } from "@/lib/auth-user";
import { readJsonObject } from "@/lib/json-body";
import { addDismissal } from "@/lib/pending/dismissal";
import { isDismissalKey } from "@/lib/pending/pending-core";

/**
 * 確認待ちの「対応しない」「確認した」（#1422）。`{ "key": "mail:<id>" }` などを受け、利用者ごとの印を残す。
 * 印は利用者の確認待ちから外すだけで、メール・提案・定期実行そのものは変えない。
 */

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "ログインが必要です。" }, { status: 401 });
  const body = await readJsonObject(request);
  if (!isDismissalKey(body?.key)) return NextResponse.json({ error: "指定が不正です。" }, { status: 400 });
  try {
    await addDismissal(user.id, body.key);
  } catch (error) {
    console.error("[aide-bot] 確認待ちの印を保存できなかった", error instanceof Error ? error.message : error);
    return NextResponse.json({ error: "保存できませんでした。時間をおいて試してください。" }, { status: 500 });
  }
  return NextResponse.json({ ok: true });
}
