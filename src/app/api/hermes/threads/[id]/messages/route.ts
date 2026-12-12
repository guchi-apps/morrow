import { NextResponse } from "next/server";

import { getCurrentUser } from "@/lib/auth-user";
import { loadThreadPage, threadOf } from "@/lib/chat-thread/view";
import { HermesError } from "@/lib/hermes/client-core";
import { describeHermesError } from "@/lib/hermes/errors";
import { isHermesProfileOwner, PROFILE_OWNER_ONLY_MESSAGE } from "@/lib/hermes/profile-owner";

/** テーマの発言（#1626）。`?before=<epochミリ秒>` はそれより前。本文はHermesの履歴をそのつど引き、保存しない。 */

export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "ログインが必要です。" }, { status: 401 });
  if (!isHermesProfileOwner(user)) return NextResponse.json({ error: PROFILE_OWNER_ONLY_MESSAGE }, { status: 403 });

  const { id } = await context.params;
  if (!(await threadOf(user.id, id))) return NextResponse.json({ error: "テーマが見つかりません。" }, { status: 404 });
  const raw = new URL(request.url).searchParams.get("before");
  const before = raw !== null && /^\d{1,15}$/.test(raw) ? Number(raw) : null;

  try {
    return NextResponse.json(await loadThreadPage(user.id, id, before));
  } catch (error) {
    const kind = error instanceof HermesError ? error.kind : "unreachable";
    console.warn(`[hermes] テーマの発言の取得に失敗（${kind}）`, error instanceof Error ? error.message : String(error));
    const failure = describeHermesError(kind);
    return NextResponse.json({ error: failure.message, kind: failure.kind }, { status: failure.status });
  }
}
