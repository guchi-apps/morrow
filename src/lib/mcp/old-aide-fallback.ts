/**
 * 改名前のAIDE（aide#927より前）への呼び出しの互換（#1270。純粋。`test/mcp-old-aide-fallback.test.ts`）。
 *
 * MorrowとAIDEは別々にデプロイするので、Morrowが先に本番へ出ると旧AIDEに改名後の名前は無い。
 * **旧AIDEが道具を実行する前に「未知のツール」と断った回だけ**、旧名で1回呼び直す。断られた回は何も
 * 実行されていないので、書き込みでも二重にならない。失敗・時間切れ・`isError` では呼び直さない。
 *
 * **本番のAIDEが改名後（aide#927）になったことを確かめたら、このファイルごと消す。**
 */

/** Morrowのサーバーが直接呼ぶ道具の、今の名前 → 改名前の名前。直接呼ぶ道具を足しても、改名後に生まれた道具は載せない。 */
export const OLD_AIDE_NAMES: Readonly<Record<string, string>> = {
  get_weather: "aide_weather",
  list_events: "aide_schedule",
  create_event: "aide_create_event",
  delete_event: "aide_delete_event",
  list_tasks: "aide_tasks",
  get_task: "aide_get_task",
  create_task: "aide_create_task",
  update_task: "aide_update_task",
  get_balances: "aide_balances",
  list_card_withdrawals: "asset_manager_card_withdrawals",
  confirm_card_withdrawal: "asset_manager_confirm_card_withdrawal",
  import_payment: "asset_manager_import_payment",
  list_subscriptions: "asset_manager_subscriptions",
  create_subscription: "asset_manager_create_subscription",
  add_subscription_price: "asset_manager_add_subscription_price",
  update_subscription: "asset_manager_update_subscription",
  record_subscription_cancellation: "asset_manager_record_subscription_cancellation",
  preview_salary: "asset_manager_salary_preview",
  get_salary_approval_status: "asset_manager_salary_approval_status",
  commit_salary: "asset_manager_salary_commit",
  get_salary: "asset_manager_salary_lookup",
  list_utility_bill_contracts: "kurashio_utility_bill_contracts",
  get_utility_bill: "kurashio_get_utility_bill",
  import_utility_bill: "kurashio_import_utility_bill",
};

/** JSON-RPCの `InvalidParams`。AIDEは未知の道具名をこのコードと下の文言で返す（`src/mcp/transport.ts`）。 */
const INVALID_PARAMS = -32602;

function isUnknownTool(message: unknown, tool: string): boolean {
  const error = (message as { error?: { code?: unknown; message?: unknown } } | null)?.error;
  return error?.code === INVALID_PARAMS && error.message === `未知のツール: ${tool}`;
}

/**
 * `tools/call` を送り、旧AIDEが道具を知らないと返した回だけ旧名で呼び直す。
 * `send` はJSON-RPCの応答をそのまま返す。
 */
export async function callWithOldAideName(
  tool: string,
  send: (name: string) => Promise<unknown>,
): Promise<unknown> {
  const message = await send(tool);
  const oldName = Object.hasOwn(OLD_AIDE_NAMES, tool) ? OLD_AIDE_NAMES[tool] : undefined;
  return oldName && isUnknownTool(message, tool) ? send(oldName) : message;
}
