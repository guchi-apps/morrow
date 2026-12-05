import { NextResponse } from "next/server";

import { getCurrentUser } from "@/lib/auth-user";
import { loadPendingMails } from "@/lib/pending/mail-actions";

/**
 * 確認待ちの「メールで対応する」（#1422）。受信トレイの一覧を引くので、今日やる・承認する（`/api/pending`）とは分けて後から出す。
 * 件名・差出人は応答にだけ載せ、Morrowには残さない。
 */

export const dynamic = "force-dynamic";

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "ログインが必要です。" }, { status: 401 });
  return NextResponse.json(await loadPendingMails(user));
}
