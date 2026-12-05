import { NextResponse } from "next/server";

import { getCurrentUser } from "@/lib/auth-user";
import { autoRegisterPending } from "@/lib/hermes/auto-approve";
import { hermesClient } from "@/lib/hermes/client";
import { isHermesProfileOwner } from "@/lib/hermes/profile-owner";
import { listProposals } from "@/lib/hermes/proposals";
import { isOpenProposal, pendingTotal } from "@/lib/pending/pending-core";
import { countTodayTasks } from "@/lib/pending/pending";

/** 「確認待ち」の件数バッジ（#1421）。取れなかった回は `count: null`（0と混ぜない）。 */

export const dynamic = "force-dynamic";

async function counted(load: () => Promise<number>): Promise<number | null> {
  try {
    return await load();
  } catch (error) {
    console.warn("[aide-bot] 確認待ちの件数の一部を取得できなかった", error instanceof Error ? error.message : error);
    return null;
  }
}

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "ログインが必要です。" }, { status: 401 });

  const approvals = async (): Promise<(number | null)[]> => {
    if (!isHermesProfileOwner(user)) return [];
    const proposals = counted(async () => (await listProposals(user.id)).filter((p) => isOpenProposal(p.status)).length);
    // 自動で登録できる案は先に済ませてから数える（`/api/hermes/reviews` と同じ順。#1362）
    await autoRegisterPending(user.id);
    return Promise.all([
      proposals,
      counted(async () => (await (await hermesClient()).pendingMemories()).length),
      counted(async () => (await (await hermesClient()).pendingSkills()).length),
    ]);
  };

  const [tasks, rest] = await Promise.all([countTodayTasks(user.id), approvals()]);
  return NextResponse.json({ count: pendingTotal([tasks, ...rest]) });
}
