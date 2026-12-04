import { NextResponse } from "next/server";

import { getCurrentUser } from "@/lib/auth-user";
import { SESSION_ID_PATTERN } from "@/lib/hermes/contract";
import { mailHeaderFor, mailOfSession } from "@/lib/hermes/mail-context";
import { isHermesProfileOwner, PROFILE_OWNER_ONLY_MESSAGE } from "@/lib/hermes/profile-owner";
import { scheduleOfSession } from "@/lib/hermes/schedule-store";

/**
 * 会話が結ばれたメール（#1284）。チャット画面の「このメールについての会話」帯が、開いた・切り替えた会話ごとに引く。
 * 自分のセッションで、メールから始めた会話だけ `{ mail: { id, subject, from } }`。それ以外は `{ mail: null }`（有無を見せない）。
 * 件名は表示用の本文キャッシュから取り、Morrowには保存しない。
 * 定期実行（#1363）が始めた会話は、その帯の `schedule: { title, startedAt }` も添える。
 */

export const dynamic = "force-dynamic";

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "ログインが必要です。" }, { status: 401 });
  if (!isHermesProfileOwner(user)) return NextResponse.json({ error: PROFILE_OWNER_ONLY_MESSAGE }, { status: 403 });

  const { id } = await context.params;
  if (!SESSION_ID_PATTERN.test(id) || /^\.+$/.test(id)) {
    return NextResponse.json({ error: "会話の指定が正しくありません。", kind: "invalid" }, { status: 400 });
  }
  const [mailId, schedule] = await Promise.all([mailOfSession(user.id, id), scheduleOfSession(user.id, id).catch(() => null)]);
  return NextResponse.json({ mail: mailId ? await mailHeaderFor(user, mailId) : null, schedule });
}
