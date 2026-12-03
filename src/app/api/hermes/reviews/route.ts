import { NextResponse } from "next/server";

import { getCurrentUser } from "@/lib/auth-user";
import { autoRegisterPending } from "@/lib/hermes/auto-approve";
import { denyUnlessProfileOwner } from "@/lib/hermes/profile-owner";
import { hermesClient } from "@/lib/hermes/client";
import { HermesError } from "@/lib/hermes/client-core";
import { describeHermesError } from "@/lib/hermes/errors";

/**
 * 記憶・スキルの確認待ちをまとめて返す（#1354。チャット画面の確認カード用）。承認・却下は既存の
 * `/api/hermes/{memory,skills}/pending/<id>`。**片方が取れなかったときは `null`（空の一覧と混ぜない）**と理由を返す。
 */

export const dynamic = "force-dynamic";

export async function GET() {
  const denied = await denyUnlessProfileOwner();
  if (denied) return denied;

  // 自動で登録できる案を先に済ませてから返す（#1362）。返答の直後の取り直しが自動承認より先に走ると、
  // 承認済みの案がカードとして残り、押すと「すでに処理された」になるため。走っている回があればその終わりを待つ
  const user = await getCurrentUser();
  if (user) await autoRegisterPending(user.id);

  let error: string | null = null;
  const fail = (label: string) => (caught: unknown) => {
    const kind = caught instanceof HermesError ? caught.kind : "unreachable";
    console.warn(`[hermes] ${label}の確認待ちの取得に失敗（${kind}）`, caught instanceof Error ? caught.message : String(caught));
    error = describeHermesError(kind).message;
    return null;
  };

  const client = await hermesClient().catch(fail("記憶・スキル"));
  const [memories, skills] = client
    ? await Promise.all([client.pendingMemories().catch(fail("記憶")), client.pendingSkills().catch(fail("スキル"))])
    : [null, null];
  return NextResponse.json({ memories, skills, error });
}
