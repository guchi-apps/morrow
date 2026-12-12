import { db } from "@/lib/db";
import { jstDayKey } from "@/lib/day-key";
import { callToolJson, connectedServerFor } from "@/lib/mcp/direct-call";
import { isPushKindEnabled } from "@/lib/push/kinds-server";
import { sendPushToUser } from "@/lib/push/subscriptions";
import {
  WORK_PENDING_TOOL,
  composeWorkAlert,
  parsePendingWork,
  workAlertKey,
  yoteiflowOrigin,
  type PendingWorkItem,
  type WorkTodoKind,
} from "@/lib/secretary/work-check-core";

/**
 * 仕事の開始を合図に、出張・年休の申請漏れ（事前申請・事後登録の未了）を確かめて知らせる（#1556・#1577）。**サーバー専用。**
 *
 * - 勤務記録はAIDEの読み取り道具で読む。YoteiFlowの判定の結果を受け取るだけで、記録の中身はDBに写さない（#732）
 * - 見つけた分だけ通知する。**問題が無い回は何も出さない**。睡眠中の保留は `sendPushToUser()` の `kind` が担う
 * - 重複は `SecretaryEvent`（type=`work-alert`・鍵 `work:<日付>:<記録id>:<種類>`）で、同じ日に同じ件を二度知らせない
 * - **確認できなかった回（AIDE未接続・取得失敗・応答の形が違う）は通知せず、ログに残す**（「漏れなし」と区別するため）
 * - 出張・年休の記録そのものを入れ忘れた場合は、この方法では見つからない
 */

export type WorkCheckResult = "disabled" | "unconnected" | "failed" | "none" | "duplicate" | "sent" | "send_failed";

export async function checkWorkApplications(userId: string, now = new Date()): Promise<WorkCheckResult> {
  try {
    if (!(await isPushKindEnabled(userId, "work-apply"))) return "disabled";

    const server = await connectedServerFor(userId, "aide");
    if (!server) {
      console.warn("[aide-bot] 出張・年休の申請漏れを確認できなかった（AIDE未接続。「漏れなし」ではない）");
      return "unconnected";
    }

    const items = parsePendingWork(await callToolJson(server, WORK_PENDING_TOOL));
    if (!items) {
      console.warn("[aide-bot] 出張・年休の申請漏れを確認できなかった（応答の形が想定と違う。「漏れなし」ではない）");
      return "failed";
    }
    if (items.length === 0) return "none";

    const day = jstDayKey(now);
    const keyOf = (item: PendingWorkItem, todo: WorkTodoKind) => workAlertKey(day, item.id, todo);
    const known = await db.secretaryEvent.findMany({
      where: { userId, type: "work-alert", dedupeKey: { in: items.flatMap((item) => item.todos.map((todo) => keyOf(item, todo))) } },
      select: { dedupeKey: true },
    });
    const knownKeys = new Set(known.map((row) => row.dedupeKey));
    // 知らせ済みの手続きだけを外す（同じ記録に後から事後登録の未了が加わった回は、その分を知らせる）
    const fresh = items
      .map((item) => ({ ...item, todos: item.todos.filter((todo) => !knownKeys.has(keyOf(item, todo))) }))
      .filter((item) => item.todos.length > 0);
    if (fresh.length === 0) return "duplicate";

    const alert = composeWorkAlert(fresh, yoteiflowOrigin(process.env.YOTEIFLOW_BASE_URL));
    if (!alert) return "none";

    const delivered = await sendPushToUser(userId, { ...alert, tag: "secretary-work-apply" }, { kind: "work-apply" });
    if (delivered === 0) return "send_failed";

    // **鍵は通知の試行が終わってから作る**（#693と同じ。先に作ると、作成と送信のあいだで止まった回の通知が失われる）。
    // 重なった呼び出しで二重に知らせうるが、取りこぼすより重複を選ぶ
    await db.secretaryEvent.createMany({
      data: fresh.flatMap((item) =>
        item.todos.map((todo) => ({ userId, type: "work-alert", dedupeKey: keyOf(item, todo), occurredAt: now, refId: item.id, pushKind: "work-apply" })),
      ),
      skipDuplicates: true,
    });
    return "sent";
  } catch (error) {
    console.error(
      "[aide-bot] 出張・年休の申請漏れを確認できなかった（取得失敗。「漏れなし」ではない）",
      error instanceof Error ? error.message : error,
    );
    return "failed";
  }
}
