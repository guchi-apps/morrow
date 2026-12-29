import { NextResponse } from "next/server";

import { getCurrentUser } from "@/lib/auth-user";
import { SESSION_ID_PATTERN } from "@/lib/hermes/contract";
import { HermesError } from "@/lib/hermes/client-core";
import { describeHermesError } from "@/lib/hermes/errors";
import { isHermesProfileOwner, PROFILE_OWNER_ONLY_MESSAGE } from "@/lib/hermes/profile-owner";
import { loadSubsessionPage } from "@/lib/subsession/history";
import { findSubsession } from "@/lib/subsession/store";
import { parseTimelineCursor } from "@/lib/hermes/timeline-core";
import { activeTurnOfSession } from "@/lib/hermes/turn-pump";

/** 分けた会話（#1749）の履歴。会話1本の `GET /api/hermes/main/messages` と同じ形で返す（画面を使い回すため）。 */

export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "ログインが必要です。" }, { status: 401 });
  if (!isHermesProfileOwner(user)) return NextResponse.json({ error: PROFILE_OWNER_ONLY_MESSAGE }, { status: 403 });

  const { id } = await context.params;
  if (!SESSION_ID_PATTERN.test(id) || !(await findSubsession(user.id, id))) {
    const failure = describeHermesError("no_session");
    return NextResponse.json({ error: failure.message, kind: failure.kind }, { status: failure.status });
  }
  const cursor = parseTimelineCursor(new URL(request.url).searchParams);
  try {
    // 読んでいる間にターンが終わると最終回答がどちらにも無くなるので、読む前の分も控える（#1372）
    const before = cursor ? null : activeTurnOfSession(user.id, id);
    const page = await loadSubsessionPage(id, cursor);
    return NextResponse.json({ ...page, activeTurn: cursor ? null : (activeTurnOfSession(user.id, id) ?? before) });
  } catch (error) {
    const kind = error instanceof HermesError ? error.kind : "unreachable";
    console.warn(`[hermes] 分けた会話の履歴の取得に失敗（${kind}）`, error instanceof Error ? error.message : String(error));
    const failure = describeHermesError(kind);
    return NextResponse.json({ error: failure.message, kind: failure.kind }, { status: failure.status });
  }
}
