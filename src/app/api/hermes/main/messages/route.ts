import { NextResponse } from "next/server";

import { getCurrentUser } from "@/lib/auth-user";
import { hermesClient } from "@/lib/hermes/client";
import { HermesError } from "@/lib/hermes/client-core";
import { describeHermesError } from "@/lib/hermes/errors";
import { currentMainSession } from "@/lib/hermes/main-session";
import { isHermesProfileOwner, PROFILE_OWNER_ONLY_MESSAGE } from "@/lib/hermes/profile-owner";
import { loadTimeline } from "@/lib/hermes/timeline";
import { parseTimelineCursor } from "@/lib/hermes/timeline-core";
import { activeTurnOfSession } from "@/lib/hermes/turn-pump";

/**
 * 会話1本の履歴（#1614）。チャット画面が開いたときと、上へ読み足すときに呼ぶ。裏の区切りは返さない。
 * クエリが無ければ末尾のページ、`before` か `session`＋`beforeAt` でそれより前。
 * 末尾のページには、実行中のターンがあれば `activeTurn` を添える（画面はそこへつなぎ直す。#1358）。
 */

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "ログインが必要です。" }, { status: 401 });
  if (!isHermesProfileOwner(user)) return NextResponse.json({ error: PROFILE_OWNER_ONLY_MESSAGE }, { status: 403 });

  const cursor = parseTimelineCursor(new URL(request.url).searchParams);
  const activeOfMain = async () => {
    const current = await currentMainSession(user.id);
    return current ? activeTurnOfSession(user.id, current.sessionId) : null;
  };

  try {
    // 読んでいる間にターンが終わると最終回答がどちらにも無くなるので、読む前の分も控える（#1372）
    const before = cursor ? null : await activeOfMain();
    // 設定の不備は、本流が空でも画面へ知らせる
    await hermesClient();
    const page = await loadTimeline(user, cursor);
    return NextResponse.json({ ...page, activeTurn: cursor ? null : ((await activeOfMain()) ?? before) });
  } catch (error) {
    const kind = error instanceof HermesError ? error.kind : "unreachable";
    console.warn(`[hermes] 会話の履歴の取得に失敗（${kind}）`, error instanceof Error ? error.message : String(error));
    const failure = describeHermesError(kind);
    return NextResponse.json({ error: failure.message, kind: failure.kind }, { status: failure.status });
  }
}
