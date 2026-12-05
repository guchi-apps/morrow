import { NextResponse } from "next/server";

import { getCurrentUser } from "@/lib/auth-user";
import { autoRegisterPending } from "@/lib/hermes/auto-approve";
import { hermesClient } from "@/lib/hermes/client";
import { isHermesProfileOwner } from "@/lib/hermes/profile-owner";
import { listProposals } from "@/lib/hermes/proposals";
import { isOpenProposal, pendingTotal } from "@/lib/pending/pending-core";
import { loadFailures } from "@/lib/pending/failures";
import { countPendingMails } from "@/lib/pending/mail-actions";
import { countTodayTasks } from "@/lib/pending/pending";
import { createTtlCache } from "@/lib/ttl-cache";

/**
 * 「確認待ち」の件数バッジ（#1421・#1422）。画面と同じ判定で数える。取れなかった回は `count: null`（0と混ぜない）。
 * 画面を移るたびに呼ばれるので、記憶・スキルの分（自動登録とブリッジへの問い合わせ）は60秒覚える。
 * 承認・完了の直後は `?fresh=1` で数え直す（#1433）。
 */

export const dynamic = "force-dynamic";

/** 利用者ごとの、記憶とスキルの保留の件数。 */
const holdingCache = createTtlCache<(number | null)[]>(60_000);

async function counted(load: () => Promise<number>): Promise<number | null> {
  try {
    return await load();
  } catch (error) {
    console.warn("[aide-bot] 確認待ちの件数の一部を取得できなかった", error instanceof Error ? error.message : error);
    return null;
  }
}

export async function GET(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "ログインが必要です。" }, { status: 401 });
  if (new URL(request.url).searchParams.get("fresh") === "1") holdingCache.forget(user.id);

  const holdings = async (): Promise<(number | null)[]> => {
    const hit = holdingCache.get(user.id);
    if (hit) return hit;
    const remember = holdingCache.begin(user.id);
    // 自動で登録できる案は先に済ませてから数える（`/api/hermes/reviews` と同じ順。#1362）
    await autoRegisterPending(user.id);
    const counts = await Promise.all([
      counted(async () => (await (await hermesClient()).pendingMemories()).length),
      counted(async () => (await (await hermesClient()).pendingSkills()).length),
    ]);
    remember(counts);
    return counts;
  };

  const approvals = async (): Promise<(number | null)[]> => {
    if (!isHermesProfileOwner(user)) return [];
    const proposals = counted(async () => (await listProposals(user.id)).filter((p) => isOpenProposal(p.status)).length);
    const [count, held, failures] = await Promise.all([proposals, holdings(), counted(async () => (await loadFailures(user.id)).length)]);
    return [count, ...held, failures];
  };

  const [tasks, mails, rest] = await Promise.all([countTodayTasks(user.id), countPendingMails(user), approvals()]);
  return NextResponse.json({ count: pendingTotal([tasks, mails, ...rest]) });
}
