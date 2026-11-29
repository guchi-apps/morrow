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
  for (const tool of ["add_shopping_item", "mark_shopping_item_purchased"]) {
    assert.ok(aide.writeTools.includes(tool), tool);
    assert.equal((aide.readTools ?? []).includes(tool), false, tool);
  }
});

test("未分類の新しい道具は許可リストに入らない", () => {
  assert.equal((aide.readTools ?? []).includes("aide_new_mutating_tool"), false);
});

