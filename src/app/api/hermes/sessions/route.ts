import { NextResponse } from "next/server";

import { getCurrentUser } from "@/lib/auth-user";
import { db } from "@/lib/db";
import { isHermesProfileOwner, PROFILE_OWNER_ONLY_MESSAGE } from "@/lib/hermes/profile-owner";
import { hermesClient } from "@/lib/hermes/client";
import { HermesError } from "@/lib/hermes/client-core";
import { SESSION_LIST_MAX_LIMIT } from "@/lib/hermes/contract";
import { describeHermesError } from "@/lib/hermes/errors";
import { mailIdsOfSessions, sessionsOfMail } from "@/lib/hermes/mail-context";
import { scheduledSessionIds } from "@/lib/hermes/schedule-store";
import { isMailMessageId } from "@/lib/mail/contract";

/**
 * 会話の一覧（#1156）。**`HermesSession`（#937）で自分のidを先に引き**、ブリッジの `GET /sessions?ids=`
 * （Morrowのセッションの題名・最終更新・件数）へ渡して返す。他の利用者・持ち主不明のセッションは載せない。
 * 自分のidは作成が新しい順に100件まで（それより古い会話は一覧に出ない）。
 * Morrowは会話の本文を保存しない（題名・件数もここを通るだけ）。
 * メールから始めた会話（#1284）には `mailId` を添える。`?mail=<メールID>` なら、そのメールに結ばれた会話だけを返す（メール本文の画面の一覧）。
 */

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "ログインが必要です。" }, { status: 401 });
  if (!isHermesProfileOwner(user)) return NextResponse.json({ error: PROFILE_OWNER_ONLY_MESSAGE }, { status: 403 });

  const mail = new URL(request.url).searchParams.get("mail");
  if (mail !== null && !isMailMessageId(mail)) return NextResponse.json({ error: "メールの指定が正しくありません。", kind: "invalid" }, { status: 400 });

  try {
    if (mail !== null) {
      const ids = await sessionsOfMail(user.id, mail);
      if (ids.length === 0) return NextResponse.json({ sessions: [] });
      const sessions = await (await hermesClient()).listSessions(ids);
      return NextResponse.json({ sessions: sessions.map((session) => ({ ...session, mailId: mail })) });
    }
    // 持ち主での絞り込みを先に行う（件数で切ってから絞ると、他の利用者・持ち主不明の会話に枠を取られて自分の会話が欠ける）
    const owned = await db.hermesSession.findMany({
      where: { userId: user.id },
      orderBy: { createdAt: "desc" },
      take: SESSION_LIST_MAX_LIMIT,
      select: { sessionId: true },
    });
    const ids = owned.map((row) => row.sessionId);
    const [sessions, mailIds, scheduled] = await Promise.all([
      (await hermesClient()).listSessions(ids),
      mailIdsOfSessions(user.id, ids).catch(() => new Map<string, string>()),
      scheduledSessionIds(user.id, ids).catch(() => new Set<string>()),
    ]);
    return NextResponse.json({
      sessions: sessions.map((session) => ({
        ...session,
        ...(mailIds.has(session.sessionId) ? { mailId: mailIds.get(session.sessionId) } : {}),
        ...(scheduled.has(session.sessionId) ? { scheduled: true } : {}),
      })),
    });
  } catch (error) {
    const kind = error instanceof HermesError ? error.kind : "unreachable";
    console.warn(`[hermes] 会話一覧の取得に失敗（${kind}）`, error instanceof Error ? error.message : String(error));
    const failure = describeHermesError(kind);
    return NextResponse.json({ error: failure.message, kind: failure.kind }, { status: failure.status });
  }
}
