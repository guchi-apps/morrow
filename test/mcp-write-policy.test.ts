import assert from "node:assert/strict";
import { test } from "node:test";

import { MCP_PRESETS } from "../src/lib/mcp/presets.ts";

const aide = MCP_PRESETS.find((p) => p.id === "aide")!;

test("読み取りの許可リストと書き込みの一覧は重ならない", () => {
  const writes = new Set(aide.writeTools);
  for (const tool of aide.readTools ?? []) {
    assert.equal(writes.has(tool), false, tool);
  }
});

test("#366で漏れていた状態変更の道具が書き込みに入っている", () => {
  for (const tool of [
    "press_room_button",
    "control_aircon",
    "upload_issue_image",
    "create_subscription",
    "add_subscription_price",
    "import_weekly_industry_report",
    "update_event",
    "delete_event",
  ]) {
    assert.ok(aide.writeTools.includes(tool), tool);
  }
});

test("カード引き落とし見込み（#910）は読み取りと書き込みに分かれて入っている", () => {
  assert.ok((aide.readTools ?? []).includes("list_card_withdrawals"));
  assert.ok(aide.writeTools.includes("confirm_card_withdrawal"));
  assert.equal((aide.readTools ?? []).includes("confirm_card_withdrawal"), false);
});

test("買い物リスト（#1258）は読み取りと書き込みに分かれて入っている", () => {
  assert.ok((aide.readTools ?? []).includes("list_shopping_items"));
  for (const tool of ["add_shopping_item", "mark_shopping_item_purchased", "update_shopping_item", "delete_shopping_item"]) {
    assert.ok(aide.writeTools.includes(tool), tool);
    assert.equal((aide.readTools ?? []).includes(tool), false, tool);
  }
});

test("各アプリの目録と取得（#1600）は読み取りだけに入っている", () => {
  for (const tool of ["list_data_sources", "query_data"]) {
    assert.ok((aide.readTools ?? []).includes(tool), tool);
    assert.equal(aide.writeTools.includes(tool), false, tool);
  }
});

test("活動記録（#1287）は読み取り2本と書き込み4本に分かれ、カード（#1466）のscopeを求める", () => {
  for (const tool of ["get_activity_status", "list_activity_records"]) {
    assert.ok((aide.readTools ?? []).includes(tool), tool);
    assert.equal(aide.writeTools.includes(tool), false, tool);
  }
  for (const tool of ["start_activity", "stop_activity", "update_running_activity", "update_activity_record"]) {
    assert.ok(aide.writeTools.includes(tool), tool);
    assert.equal((aide.readTools ?? []).includes(tool), false, tool);
  }
  // activity:read・activity:write はまとめた権限に含まれる（#1599）
  assert.ok((aide.scopes ?? []).includes("assistant"));
});

test("タスクの完了（#1421）は書き込みに入っている", () => {
  assert.ok(aide.writeTools.includes("complete_task"));
  assert.equal((aide.readTools ?? []).includes("complete_task"), false);
});

test("未分類の新しい道具は許可リストに入らない", () => {
  assert.equal((aide.readTools ?? []).includes("aide_new_mutating_tool"), false);
});

test("#1598の金融情報の読み取りは読み取りの許可リストだけに入る", () => {
  for (const tool of ["get_ledger_balances", "get_investment_performance", "get_subscription_breakdown", "list_credit_cards"]) {
    assert.ok((aide.readTools ?? []).includes(tool), tool);
    assert.equal(aide.writeTools.includes(tool), false, tool);
  }
});
