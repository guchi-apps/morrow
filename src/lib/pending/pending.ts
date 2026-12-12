import { jstDayKey } from "@/lib/day-key";
import { forgetCached } from "@/lib/dashboard/aide";
import { fetchOpenTaskResponses } from "@/lib/mail/link";
import { parseTaskSnapshot, type TaskSnapshot } from "@/lib/mail/tracking-task";
import { callTaskCompleteToolJson, callToolJson, connectedServerFor, type ToolJson } from "@/lib/mcp/direct-call";
import type { ConnectedServer } from "@/lib/mcp/connections";
import { createTtlCache } from "@/lib/ttl-cache";

import { completeTaskKey, todayTasks, type TodayTasksView } from "./pending-core";

/**
 * 確認待ちの画面（#1421）の「今日やる」。**サーバー専用。** タスクはAIDE（YoteiFlow）が持ち主で、Morrowは保存しない。
 * 画面は開くたびに取り直し、件数バッジだけが60秒の控えを使う（完了させたら捨てる）。
 */

const countCache = createTtlCache<number>(60_000);

export async function loadTodayTasks(userId: string, now = new Date()): Promise<TodayTasksView> {
  try {
    const server = await connectedServerFor(userId, "aide");
    if (!server) return { status: "unconnected" };
    const day = jstDayKey(now);
    const remember = countCache.begin(`${userId}:${day}`);
    const tasks = todayTasks(await fetchOpenTaskResponses(server), day);
    remember(tasks.length);
    return { status: "ok", tasks };
  } catch (error) {
    console.error("[aide-bot] 今日やるタスクを取得できなかった", error instanceof Error ? error.message : error);
    return { status: "failed" };
  }
}

/** バッジ用の件数。未接続は0（出すものが無い）、取れなかった回は `null`。 */
export async function countTodayTasks(userId: string, now = new Date()): Promise<number | null> {
  const hit = countCache.get(`${userId}:${jstDayKey(now)}`);
  if (hit !== undefined) return hit;
  const view = await loadTodayTasks(userId, now);
  if (view.status === "unconnected") return 0;
  return view.status === "ok" ? view.tasks.length : null;
}

export type CompleteTaskResult = { ok: true } | { ok: false; message: string };

async function readTask(server: ConnectedServer, taskId: string): Promise<TaskSnapshot | null> {
  try {
    return parseTaskSnapshot(await callToolJson(server, "get_task", { taskId }));
  } catch (error) {
    console.error("[aide-bot] 完了させるタスクを読めなかった", error instanceof Error ? error.message : error);
    return null;
  }
}

/** タスクを書き換えた後に、件数と今日の状態の控えを捨てる（完了と、メールからの日付の変更 #1584）。 */
export function forgetTaskCaches(userId: string): void {
  const day = jstDayKey(new Date());
  countCache.forget(`${userId}:${day}`);
  // チャットに添える今日の状態（#1149）が、完了したタスクを5分間「未完了」と言わないようにする
  forgetCached(`today-tasks:${userId}:${day}`);
  // チャットの声かけ（#1546）の「今日やる」も同じ
  forgetCached(`greeting-tasks:${userId}:${day}`);
}

/** 利用者が画面で「完了」を押したタスクを完了にする。版は直前に読み直す。 */
export async function completeTask(userId: string, taskId: string): Promise<CompleteTaskResult> {
  const server = await connectedServerFor(userId, "aide");
  if (!server) return { ok: false, message: "AIDEが接続されていません。設定の接続から繋いでください。" };

  const task = await readTask(server, taskId);
  if (!task) return { ok: false, message: "タスクを読めなかったため、完了にしませんでした。時間をおいて試してください。" };
  if (task.status === "completed") {
    forgetTaskCaches(userId);
    return { ok: true };
  }
  if (task.status !== "open") return { ok: false, message: "このタスクは未完了ではないため、完了にしませんでした。" };

  let written: ToolJson | null = null;
  try {
    written = await callTaskCompleteToolJson(server, "complete_task", { taskId, version: task.version, idempotencyKey: completeTaskKey(taskId, task.version) });
  } catch (error) {
    console.error("[aide-bot] タスクの完了に失敗した", error instanceof Error ? error.message : error);
  }
  forgetTaskCaches(userId);
  if (written?.ok === false && written.kind === "conflict") {
    return { ok: false, message: "タスクがほかで変更されたため、完了にしませんでした。もう一度押してください。" };
  }
  // 失敗も `isError` にならず `{ok:false}` で返るので、呼べただけでは成功にしない。はっきりしなければ読み直す
  if (written && written.ok !== false && parseTaskSnapshot(written)?.status === "completed") return { ok: true };
  if ((await readTask(server, taskId))?.status === "completed") return { ok: true };
  return { ok: false, message: "完了できたことを確認できませんでした。YoteiFlowで確かめてから、もう一度押してください。" };
}
