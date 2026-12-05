import { NextResponse } from "next/server";

import { getCurrentUser } from "@/lib/auth-user";
import { isHermesProfileOwner } from "@/lib/hermes/profile-owner";
import { listProposals, withMails } from "@/lib/hermes/proposals";
import { isOpenProposal } from "@/lib/pending/pending-core";
import { loadFailures } from "@/lib/pending/failures";
import { loadTodayTasks } from "@/lib/pending/pending";

/**
 * 確認待ちの画面（#1421）の中身。今日やるタスクと、チャットの未承認の提案・うまくいかなかった操作（#1422。profileの持ち主だけ）。
 * メールで対応するものは `/api/pending/mail`（受信トレイを引くので分ける）。
 * 記憶・スキルの案は `/api/hermes/reviews`。**取れなかった提案は `null`（空の一覧と混ぜない）。**
 */

export const dynamic = "force-dynamic";

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "ログインが必要です。" }, { status: 401 });

  const proposals = async () => {
    if (!isHermesProfileOwner(user)) return [];
    try {
      const open = (await listProposals(user.id)).filter((p) => isOpenProposal(p.status));
      return await Promise.all(open.map((p) => withMails(user, p)));
    } catch (error) {
      console.error("[aide-bot] 確認待ちの提案を取得できなかった", error instanceof Error ? error.message : error);
      return null;
    }
  };

  const failures = async () => {
    if (!isHermesProfileOwner(user)) return [];
    try {
      return await loadFailures(user.id);
    } catch (error) {
      console.error("[aide-bot] うまくいかなかった操作を取得できなかった", error instanceof Error ? error.message : error);
      return null;
    }
  };

  const [tasks, open, failed] = await Promise.all([loadTodayTasks(user.id), proposals(), failures()]);
  return NextResponse.json({ tasks, proposals: open, failures: failed });
}
