import { listConnectedServers, type ConnectedServer } from "@/lib/mcp/connections";
import { findPreset } from "@/lib/mcp/presets";
import { readMcpBody } from "@/lib/mcp/rpc-body";
import { toolErrorJson, toolErrorReason, toolErrorStatus } from "@/lib/mcp/tool-error";

/**
 * MCPの道具をモデルを通さずに1本呼ぶ（#573）。
 *
 * aide-botはMCPクライアントを実装しておらず、道具を呼ぶのはずっとCodexだった（#131）。
 * ダッシュボードの天気・予定は構造化JSONを返す道具をそのまま描くだけなので、Codexを挟むと
 * 数十秒待たされ利用枠も減る。**依存は足さず**、Streamable HTTPの最小の手順
 * （`initialize` → `notifications/initialized` → `tools/call`）だけをfetchで行う。
 *
 * - 応答は `application/json` と `text/event-stream`（SSE）のどちらでも読む（`readMcpBody()`）
 * - `Mcp-Session-Id` が返ればそれ以降に付ける。返らない（ステートレスな）サーバーでも通る
 * - **書き込みの道具は呼ばない。** 呼び出し側が名指しした読み取りの道具だけを想定している
 *   （`MCP_PRESETS` の `writeTools` に入っている名前は断る）
 */

const PROTOCOL_VERSION = "2025-06-18";
const REQUEST_TIMEOUT_MS = 8_000;
/** 書き込みの `tools/call` だけ長く待つ（Asset Managerの判定が重い回がある。`initialize` 等は8秒のまま。#709）。 */
const WRITE_CALL_TIMEOUT_MS = 30_000;

export class McpCallError extends Error {
  /** 道具が `isError` で返した、画面に出してよい短い理由（`reason`）。無ければnull。本文・スタックは含めない。 */
  readonly reason: string | null;
  /** 道具が `isError` の結果に載せた `status`（`conflict` など。#1100）。無ければnull。 */
  readonly status: string | null;
  /**
   * `isError` の結果をJSONとして読めたときの中身（#1170。給与の道具は `code`・`existingSalaryId`・`registered` を載せる）。
   * 読むのは呼び出し側が形を検証してから。画面・ログへそのまま出さない。
   */
  readonly body: ToolJson | null;
  constructor(message: string, reason: string | null = null, status: string | null = null, body: ToolJson | null = null) {
    super(message);
    this.reason = reason;
    this.status = status;
    this.body = body;
  }
}

/** 結果のテキストをJSONとして読めたもの。読めなければ例外。 */
export type ToolJson = Record<string, unknown>;

/** プリセットのidで、いま使える接続を1つ選ぶ。無ければnull（未接続）。 */
export async function connectedServerFor(userId: string, presetId: string): Promise<ConnectedServer | null> {
  const servers = await listConnectedServers(userId);
  return servers.find((server) => findPreset(server.url)?.id === presetId) ?? null;
}

async function post(
  server: ConnectedServer,
  sessionId: string | null,
  body: unknown,
  timeoutMs = REQUEST_TIMEOUT_MS,
): Promise<{ sessionId: string | null; message: unknown }> {
  const response = await fetch(server.url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${server.accessToken}`,
      "MCP-Protocol-Version": PROTOCOL_VERSION,
      ...(sessionId ? { "Mcp-Session-Id": sessionId } : {}),
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!response.ok && response.status !== 202) {
    throw new McpCallError(`${server.label} が ${response.status} を返しました`);
  }

  const nextSession = response.headers.get("mcp-session-id") ?? sessionId;
  const text = await response.text();
  const message = text.trim() === "" ? null : readMcpBody(text, response.headers.get("content-type"));
  return { sessionId: nextSession, message };
}

function resultOf(message: unknown, label: string): Record<string, unknown> {
  if (!message || typeof message !== "object") throw new McpCallError(`${label} の応答を読めませんでした`);
  const record = message as Record<string, unknown>;
  if (record.error) {
    const detail = (record.error as { message?: unknown }).message;
    throw new McpCallError(`${label} がエラーを返しました: ${typeof detail === "string" ? detail : "不明"}`);
  }
  if (!record.result || typeof record.result !== "object") throw new McpCallError(`${label} の応答に結果がありません`);
  return record.result as Record<string, unknown>;
}

/**
 * 道具を1本呼び、結果の最初のテキストをJSONとして返す。
 *
 * AIDEの道具は `content[0].text` にJSON文字列を入れて返す（`structuredContent` があればそちらを使う）。
 * `isError` が立った回は失敗として投げる——「空だった」と混ぜない（#214）。
 */
export async function callToolJson(
  server: ConnectedServer,
  tool: string,
  args: Record<string, unknown> = {},
): Promise<ToolJson> {
  if (findPreset(server.url)?.writeTools.includes(tool)) {
    throw new McpCallError(`${tool} は書き込みの道具なので、ここからは呼びません`);
  }
  return callTool(server, tool, args);
}

/**
 * 利用者が画面で承認した書き込みだけを通す、名指しの許可リスト（#689。メールの提案の実行）。
 * `callToolJson()` の「書き込みは断る」は変えず、ここに挙げた3本だけを呼べる別の入口にしてある。
 */
export const MAIL_FLOW_WRITE_TOOLS = ["create_task", "create_event", "import_payment"] as const;
export type MailFlowWriteTool = (typeof MAIL_FLOW_WRITE_TOOLS)[number];

export async function callWriteToolJson(
  server: ConnectedServer,
  tool: MailFlowWriteTool,
  args: Record<string, unknown>,
): Promise<ToolJson> {
  if (!(MAIL_FLOW_WRITE_TOOLS as readonly string[]).includes(tool)) {
    throw new McpCallError(`${tool} は許可していない書き込みの道具です`);
  }
  return callTool(server, tool, args, WRITE_CALL_TIMEOUT_MS);
}

/**
 * メールの確定額でカードの引き落とし見込みを上書きする書き込み（#910）の許可リスト。
 * 利用者がメール詳細の確認で押したときだけ、Morrowのサーバーが呼ぶ。メール用（上）・Hermes用（下）とは別の入口。
 */
export const CARD_WITHDRAWAL_WRITE_TOOLS = ["confirm_card_withdrawal"] as const;
export type CardWithdrawalWriteTool = (typeof CARD_WITHDRAWAL_WRITE_TOOLS)[number];

export async function callCardWithdrawalWriteToolJson(
  server: ConnectedServer,
  tool: CardWithdrawalWriteTool,
  args: Record<string, unknown>,
): Promise<ToolJson> {
  if (!(CARD_WITHDRAWAL_WRITE_TOOLS as readonly string[]).includes(tool)) {
    throw new McpCallError(`${tool} は許可していない書き込みの道具です`);
  }
  return callTool(server, tool, args, WRITE_CALL_TIMEOUT_MS);
}

/**
 * 電気・ガスの請求をクラシオ（kurashio）へ登録する書き込み（#1100）の許可リスト。
 * メールの分析で請求の確定額が読めたときに、Morrowのサーバーが呼ぶ。AIDE側が冪等（同じ内容は `duplicate`、値違いは `conflict`）。
 */
export const UTILITY_BILL_WRITE_TOOLS = ["import_utility_bill"] as const;
export type UtilityBillWriteTool = (typeof UTILITY_BILL_WRITE_TOOLS)[number];

export async function callUtilityBillWriteToolJson(
  server: ConnectedServer,
  tool: UtilityBillWriteTool,
  args: Record<string, unknown>,
): Promise<ToolJson> {
  if (!(UTILITY_BILL_WRITE_TOOLS as readonly string[]).includes(tool)) {
    throw new McpCallError(`${tool} は許可していない書き込みの道具です`);
  }
  return callTool(server, tool, args, WRITE_CALL_TIMEOUT_MS);
}

/**
 * 追跡番号を既存タスクのメモへ書き足す（#1211）書き込みの許可リスト。メール画面で利用者が押したときだけ呼ぶ。
 * **引数は `taskId`・`version`・`memo` に固定する**（題名・期限などは変えない。冪等キーの口は道具に無い）。
 */
export const TASK_MEMO_WRITE_TOOLS = ["update_task"] as const;
export type TaskMemoWriteTool = (typeof TASK_MEMO_WRITE_TOOLS)[number];

export async function callTaskMemoWriteToolJson(
  server: ConnectedServer,
  tool: TaskMemoWriteTool,
  args: { taskId: string; version: string; memo: string },
): Promise<ToolJson> {
  if (!(TASK_MEMO_WRITE_TOOLS as readonly string[]).includes(tool)) {
    throw new McpCallError(`${tool} は許可していない書き込みの道具です`);
  }
  return callTool(server, tool, { taskId: args.taskId, version: args.version, memo: args.memo }, WRITE_CALL_TIMEOUT_MS);
}

/**
 * タスクの日付を到着予定日へ合わせる（#1584）書き込み。メール画面で利用者が押したときだけ呼ぶ。
 * **道具は `update_task`、引数は `taskId`・`version` と、予定日（`planned`）か期限（`due`）の1つに固定する。**
 */
export async function callTaskDateWriteToolJson(
  server: ConnectedServer,
  args: { taskId: string; version: string; field: "planned" | "due"; value: string },
): Promise<ToolJson> {
  const date = args.field === "due" ? { due: args.value } : { planned: args.value };
  return callTool(server, "update_task", { taskId: args.taskId, version: args.version, ...date }, WRITE_CALL_TIMEOUT_MS);
}

/**
 * メールの提案「メモに残す」（#1435）で移動・予定のメモを書く許可リスト。利用者がシートで押したときだけ呼ぶ。
 * **引数は対象のidと本文だけ。**
 */
export const NOTE_WRITE_TOOLS = ["append_travel_note", "replace_travel_note", "append_event_note", "replace_event_note"] as const;
export type NoteWriteTool = (typeof NOTE_WRITE_TOOLS)[number];

export async function callNoteWriteToolJson(
  server: ConnectedServer,
  tool: NoteWriteTool,
  args: { travelId: string; text: string } | { eventId: string; calendarId: string; text: string },
): Promise<ToolJson> {
  if (!(NOTE_WRITE_TOOLS as readonly string[]).includes(tool)) {
    throw new McpCallError(`${tool} は許可していない書き込みの道具です`);
  }
  return callTool(server, tool, { ...args }, WRITE_CALL_TIMEOUT_MS);
}

/**
 * 確認待ちの画面（#1421）でタスクを完了にする書き込みの許可リスト。利用者が行の「完了」を押したときだけ呼ぶ。
 * **引数は `taskId`・`version`・`idempotencyKey` に固定する。**
 */
export const TASK_COMPLETE_WRITE_TOOLS = ["complete_task"] as const;
export type TaskCompleteWriteTool = (typeof TASK_COMPLETE_WRITE_TOOLS)[number];

export async function callTaskCompleteToolJson(
  server: ConnectedServer,
  tool: TaskCompleteWriteTool,
  args: { taskId: string; version: string; idempotencyKey: string },
): Promise<ToolJson> {
  if (!(TASK_COMPLETE_WRITE_TOOLS as readonly string[]).includes(tool)) {
    throw new McpCallError(`${tool} は許可していない書き込みの道具です`);
  }
  return callTool(server, tool, { taskId: args.taskId, version: args.version, idempotencyKey: args.idempotencyKey }, WRITE_CALL_TIMEOUT_MS);
}

/**
 * チャットの活動記録カード（#1466）の開始・終了の許可リスト。利用者がカードのボタンを押したときだけ呼ぶ。
 * 記録の修正（`update_*`）はここへ足さない。
 */
export const ACTIVITY_WRITE_TOOLS = ["start_activity", "stop_activity"] as const;
export type ActivityWriteTool = (typeof ACTIVITY_WRITE_TOOLS)[number];

export async function callActivityWriteToolJson(
  server: ConnectedServer,
  tool: ActivityWriteTool,
  args: Record<string, unknown>,
): Promise<ToolJson> {
  if (!(ACTIVITY_WRITE_TOOLS as readonly string[]).includes(tool)) {
    throw new McpCallError(`${tool} は許可していない書き込みの道具です`);
  }
  return callTool(server, tool, args, WRITE_CALL_TIMEOUT_MS);
}

/**
 * 給与明細PDFの取り込み（#1170）の許可リスト。メール画面で利用者が押したときだけ、Morrowのサーバーが呼ぶ。
 * 解析（preview）はAsset Managerに承認待ちの記録を作るので書き込み扱い。保存（commit）は本人がAsset Managerの画面で
 * 承認した後だけ（AIDE・Asset Managerの両方が承認状態を確かめる）。PDFの解析が重いので待ち時間を長めにとる。
 */
export const SALARY_WRITE_TOOLS = ["preview_salary", "commit_salary"] as const;
export type SalaryWriteTool = (typeof SALARY_WRITE_TOOLS)[number];
const SALARY_CALL_TIMEOUT_MS = 60_000;

export async function callSalaryWriteToolJson(
  server: ConnectedServer,
  tool: SalaryWriteTool,
  args: Record<string, unknown>,
): Promise<ToolJson> {
  if (!(SALARY_WRITE_TOOLS as readonly string[]).includes(tool)) {
    throw new McpCallError(`${tool} は許可していない書き込みの道具です`);
  }
  return callTool(server, tool, args, SALARY_CALL_TIMEOUT_MS);
}

/**
 * チャットの添付画像をIssueDeckの画像置き場へ保存する（#1282）。利用者が送信前に「Issueに貼る」をオンにした回だけ呼ぶ。
 * **引数は `dataBase64`・`mimeType` に固定する。** 保存した画像はこの経路から消せない。
 */
export async function callIssueImageUploadToolJson(
  server: ConnectedServer,
  args: { dataBase64: string; mimeType: string },
): Promise<ToolJson> {
  // AIDEからIssueDeckへの送信は30秒まで待つので、それより長く待つ
  return callTool(server, "upload_issue_image", { dataBase64: args.dataBase64, mimeType: args.mimeType }, 40_000);
}

/**
 * Hermesの提案（#748）を利用者が承認したあとだけ、Morrowのサーバーが呼ぶ書き込みの許可リスト。
 * メール用（上）とは型を分けてあり、広げても `callWriteToolJson()` の3本は変わらない。
 * `docs/hermes-actions.md` の「取り消せない書き込み」の表と揃える。
 */
export const HERMES_WRITE_TOOLS = [
  "delete_event",
  "delete_shopping_item",
  "import_payment",
  "create_subscription",
  "add_subscription_price",
  "update_subscription",
  "record_subscription_cancellation",
  "create_issue",
  // #1435。行が消えうるメモの置き換え。追記（`append_*_note`）はHermesが直接呼ぶ
  "replace_travel_note",
  "replace_event_note",
] as const;
export type HermesWriteTool = (typeof HERMES_WRITE_TOOLS)[number];

export async function callHermesWriteToolJson(
  server: ConnectedServer,
  tool: HermesWriteTool,
  args: Record<string, unknown>,
): Promise<ToolJson> {
  if (!(HERMES_WRITE_TOOLS as readonly string[]).includes(tool)) {
    throw new McpCallError(`${tool} は許可していない書き込みの道具です`);
  }
  // 予定の削除は、承認の前の確認（`previewDeleteEvent()`）と同じ道具。ここでは**実行用**なので dryRun を持ち込ませない。
  if ("dryRun" in args) throw new McpCallError("実行用の呼び出しに dryRun は渡せません");
  return callTool(server, tool, args, WRITE_CALL_TIMEOUT_MS);
}

/**
 * 予定の削除の**確認だけ**（`dryRun: true`）。削除はしない。`dryRun` はここでリテラルに固定してあり、
 * 引数からは上書きできない（付け忘れると承認の前に予定が消えるため、実行用の入口と分けた）。
 */
export async function previewDeleteEvent(
  server: ConnectedServer,
  target: { eventId: string; calendarId: string; title: string },
): Promise<ToolJson> {
  return callTool(
    server,
    "delete_event",
    { eventId: target.eventId, calendarId: target.calendarId, title: target.title, dryRun: true },
    WRITE_CALL_TIMEOUT_MS,
  );
}


/** 買い物リストの削除の**確認だけ**（#1607）。`previewDeleteEvent()` と同じく `dryRun` はここで固定する。 */
export async function previewDeleteShoppingItem(server: ConnectedServer, itemId: string): Promise<ToolJson> {
  return callTool(server, "delete_shopping_item", { itemId, dryRun: true }, WRITE_CALL_TIMEOUT_MS);
}

async function callTool(
  server: ConnectedServer,
  tool: string,
  args: Record<string, unknown>,
  callTimeoutMs = REQUEST_TIMEOUT_MS,
): Promise<ToolJson> {
  const init = await post(server, null, {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "aide-bot-dashboard", version: "1" },
    },
  });
  resultOf(init.message, server.label);

  await post(server, init.sessionId, { jsonrpc: "2.0", method: "notifications/initialized" });

  const { message } = await post(server, init.sessionId, {
    jsonrpc: "2.0",
    id: 2,
    method: "tools/call",
    params: { name: tool, arguments: args },
  }, callTimeoutMs);
  const result = resultOf(message, server.label);

  if (result.isError === true) {
    const reason = toolErrorReason(result);
    throw new McpCallError(`${tool} が失敗を返しました${reason ? `: ${reason}` : ""}`, reason, toolErrorStatus(result), toolErrorJson(result));
  }

  if (result.structuredContent && typeof result.structuredContent === "object") {
    return result.structuredContent as ToolJson;
  }

  const content = Array.isArray(result.content) ? result.content : [];
  const text = content.find(
    (item): item is { type: "text"; text: string } =>
      !!item && typeof item === "object" && (item as { type?: unknown }).type === "text" &&
      typeof (item as { text?: unknown }).text === "string",
  )?.text;
  if (!text) throw new McpCallError(`${tool} の結果にテキストがありません`);

  try {
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not object");
    return parsed as ToolJson;
  } catch {
    throw new McpCallError(`${tool} の結果をJSONとして読めませんでした`);
  }
}
