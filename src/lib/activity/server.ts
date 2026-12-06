import { parseActivityStatus, readActivityOutcome, startArgs, stopArgs, ACTIVITY_UNKNOWN, type ActivityActionInput, type ActivityOutcome, type ActivityStatus } from "@/lib/activity/core";
import { callActivityWriteToolJson, callToolJson, connectedServerFor, McpCallError } from "@/lib/mcp/direct-call";

/**
 * 活動記録カード（#1466）のAIDEの呼び出し。**サーバー専用。** 台帳はYoteiFlowで、Morrowは保存もキャッシュもしない。
 */

const NOT_CONNECTED = "AIDEに接続していません。設定の接続を確かめてください。";

export type ActivityStatusResult = { ok: true; status: ActivityStatus } | { ok: false; message: string };

function logFailure(label: string, error: unknown): void {
  console.error(`[aide-bot] ${label}`, error instanceof Error ? error.message : error);
}

export async function activityStatus(userId: string): Promise<ActivityStatusResult> {
  try {
    const server = await connectedServerFor(userId, "aide");
    if (!server) return { ok: false, message: NOT_CONNECTED };
    const status = parseActivityStatus(await callToolJson(server, "get_activity_status"));
    return status ? { ok: true, status } : { ok: false, message: "活動記録を取得できませんでした。" };
  } catch (error) {
    logFailure("活動記録を読めなかった", error);
    return { ok: false, message: (error instanceof McpCallError && error.reason) || "活動記録を取得できませんでした。" };
  }
}

export async function runActivityAction(userId: string, input: ActivityActionInput): Promise<ActivityOutcome> {
  let server;
  try {
    server = await connectedServerFor(userId, "aide");
  } catch (error) {
    logFailure("AIDEの接続を読めなかった", error);
    return { ok: false, message: "操作できませんでした。", unknown: false };
  }
  if (!server) return { ok: false, message: NOT_CONNECTED, unknown: false };
  try {
    const response =
      input.action === "start"
        ? await callActivityWriteToolJson(server, "start_activity", startArgs(input))
        : await callActivityWriteToolJson(server, "stop_activity", stopArgs(input));
    return readActivityOutcome(input.action, response);
  } catch (error) {
    logFailure(`活動記録の操作（${input.action}）に失敗した`, error);
    // 道具が断った理由があれば何も変わっていない。通信の失敗・時間切れは結果が分からない
    if (error instanceof McpCallError && error.reason) return { ok: false, message: error.reason, unknown: false };
    return { ok: false, message: ACTIVITY_UNKNOWN, unknown: true };
  }
}
