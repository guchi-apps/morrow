/**
 * 改名前のAIDEの道具名 → 今の名前（aide#927・#1263。純粋。`hermes-bridge` からも読むので依存を持たない）。
 *
 * **Morrowから呼ぶ名前には使わない**（改名前のAIDEへの呼び直しは `src/lib/mcp/old-aide-fallback.ts`。#1270）。改名前の名前が残りうる入力を読むためだけの表:
 * 承認待ち・結果不明の提案の行、subpcの古い `SOUL.md` から出る提案、改名前の会話の道具名。
 */
const LEGACY_AIDE_TOOL_NAMES: Readonly<Record<string, string>> = {
  aide_schedule: "list_events",
  aide_tasks: "list_tasks",
  aide_get_task: "get_task",
  aide_get_travel: "get_travel",
  aide_weather: "get_weather",
  aide_current_location: "get_current_location",
  aide_garbage_collection: "get_garbage_collection",
  aide_balances: "get_balances",
  aide_fixed_costs: "get_fixed_costs",
  aide_utility_bills: "get_utility_bill_trend",
  aide_room_sensors: "get_room_sensors",
  aide_room_buttons: "list_room_buttons",
  aide_aircon_status: "get_aircon_status",
  aide_printer_status: "get_printer_status",
  aide_work_reports: "list_work_reports",
  asset_manager_subscriptions: "list_subscriptions",
  asset_manager_salary_lookup: "get_salary",
  kurashio_get_utility_bill: "get_utility_bill",
  kurashio_get_kepco_hourly: "get_hourly_power_usage",
  kurashio_utility_bill_contracts: "list_utility_bill_contracts",
  aide_ping: "ping",
  aide_connection_permissions: "get_connection_permissions",
  aide_mail_search: "search_mail",
  aide_mail_get: "get_mail",
  aide_create_task: "create_task",
  aide_update_task: "update_task",
  aide_complete_task: "complete_task",
  aide_reopen_task: "reopen_task",
  aide_skip_task: "skip_task",
  aide_unskip_task: "unskip_task",
  aide_create_travel: "create_travel",
  aide_create_event: "create_event",
  aide_update_event: "update_event",
  aide_create_issue: "create_issue",
  aide_aircon_control: "control_aircon",
  aide_delete_event: "delete_event",
  asset_manager_import_payment: "import_payment",
  asset_manager_create_subscription: "create_subscription",
  asset_manager_add_subscription_price: "add_subscription_price",
  asset_manager_update_subscription: "update_subscription",
  asset_manager_record_subscription_cancellation: "record_subscription_cancellation",
};

/** 改名前の名前なら今の名前へ。それ以外はそのまま。 */
export function currentToolName(name: string): string {
  return Object.hasOwn(LEGACY_AIDE_TOOL_NAMES, name) ? LEGACY_AIDE_TOOL_NAMES[name]! : name;
}

export const LEGACY_TOOL_NAME_ENTRIES: readonly (readonly [string, string])[] = Object.entries(LEGACY_AIDE_TOOL_NAMES);
