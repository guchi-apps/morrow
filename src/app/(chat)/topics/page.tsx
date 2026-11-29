import { redirect } from "next/navigation";

import { TopicsView } from "@/components/chat/topics-view";
import { getCurrentUser } from "@/lib/auth-user";
import { db } from "@/lib/db";
import { countSubscriptions } from "@/lib/push/subscriptions";
import { topicBoard } from "@/lib/topics";

// 仕入れるたびに変わるので、ビルド時の値を配らない。
export const dynamic = "force-dynamic";

export const metadata = { title: "ニュース" };

/**
 * 仕入れたニュースの一覧（#144）。ログイン中の本人ぶんだけを出す。
 *
 * **この画面は取り出すだけで、仕入れは走らせない。** 仕入れの起点は「最近の記事を取得する」ボタンと定時のお知らせの直前だけ（#660）で、
 * この画面を開いただけでは27秒の検索は始まらない。
 */
export default async function TopicsPage() {
  const user = await getCurrentUser();
  if (!user) {
    redirect("/login");
  }

  // 「◯時間前」を出すため、表示の基準になる時刻をサーバー側で決めて渡す。
  const now = new Date();
  const [board, schedules, deviceCount] = await Promise.all([
    topicBoard(user.id, now),
    db.scheduledPush.findMany({
      where: { userId: user.id },
      orderBy: [{ hour: "asc" }, { minute: "asc" }, { id: "asc" }],
      select: { id: true, daysMask: true, hour: true, minute: true, category: true, enabled: true },
    }),
    countSubscriptions(user.id),
  ]);

  // 「前回開いた時刻」は読むだけで、ここでは更新しない（更新は画面が開いたときの1回のPOST。#418）。
  // ここで書くと、同じ画面の `router.refresh()` のたびに「NEW」が消える。
  return (
    <TopicsView board={board} now={now} seenAt={user.topicsSeenAt} schedules={schedules} hasDevice={deviceCount > 0} />
  );
}
