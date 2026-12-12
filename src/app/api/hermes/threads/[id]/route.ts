import { NextResponse } from "next/server";

import { getCurrentUser } from "@/lib/auth-user";
import { deleteThread } from "@/lib/chat-thread/assign";
import { isHermesProfileOwner, PROFILE_OWNER_ONLY_MESSAGE } from "@/lib/hermes/profile-owner";

/** テーマの削除（#1626）。分け方の印が消えるだけで、会話は残る。 */

export const dynamic = "force-dynamic";

export async function DELETE(_request: Request, context: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "ログインが必要です。" }, { status: 401 });
  if (!isHermesProfileOwner(user)) return NextResponse.json({ error: PROFILE_OWNER_ONLY_MESSAGE }, { status: 403 });

  const { id } = await context.params;
  if (!(await deleteThread(user.id, id))) return NextResponse.json({ error: "テーマが見つかりません。" }, { status: 404 });
  return NextResponse.json({ ok: true });
}
