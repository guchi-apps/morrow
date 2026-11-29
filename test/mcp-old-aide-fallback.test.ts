import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { currentToolName } from "../src/lib/hermes/legacy-tool-names.ts";
import { callWithOldAideName, OLD_AIDE_NAMES } from "../src/lib/mcp/old-aide-fallback.ts";

// 旧AIDE（aide 4f29c18 `src/mcp/transport.ts`）が未知の道具名に返す応答の形（2026-11-29にコードで確認）。
const unknown = (name: string) => ({ jsonrpc: "2.0", id: 2, error: { code: -32602, message: `未知のツール: ${name}` } });
const ok = { jsonrpc: "2.0", id: 2, result: { content: [{ type: "text", text: "{}" }] } };

function server(respond: (name: string) => unknown) {
  const called: string[] = [];
  return { called, send: async (name: string) => (called.push(name), respond(name)) };
}

test("改名後のAIDEには新しい名前で1回だけ呼ぶ", async () => {
  const s = server(() => ok);
  assert.equal(await callWithOldAideName("create_task", s.send), ok);
  assert.deepEqual(s.called, ["create_task"]);
});

test("旧AIDEが知らないと返した回だけ旧名で呼び直す", async () => {
  const s = server((name) => (name === "asset_manager_card_withdrawals" ? ok : unknown(name)));
  assert.equal(await callWithOldAideName("list_card_withdrawals", s.send), ok);
  assert.deepEqual(s.called, ["list_card_withdrawals", "asset_manager_card_withdrawals"]);
});

test("実行されたかもしれない失敗では呼び直さない", async () => {
  const others = [
    { error: { code: -32602, message: "params.name が必要です" } },
    { error: { code: -32603, message: "未知のツール: create_task" } },
    { error: { code: -32602, message: "未知のツール: list_tasks" } },
    { result: { isError: true, content: [{ type: "text", text: "未知のツール: create_task" }] } },
    null,
  ];
  for (const response of others) {
    const s = server(() => response);
    assert.equal(await callWithOldAideName("create_task", s.send), response);
    assert.deepEqual(s.called, ["create_task"]);
  }
  let count = 0;
  await assert.rejects(callWithOldAideName("create_task", async () => {
    count += 1;
    throw new Error("timeout");
  }));
  assert.equal(count, 1);
});

test("Morrowが直接呼ぶ道具はすべて旧名を持つ", () => {
  const files = [
    "dashboard/aide.ts", "mail/link.ts", "mail/calendars.ts", "mail/suggest.ts", "mail/suggest-core.ts",
    "mail/salary.ts", "mail/utility-bill.ts", "mail/withdrawal.ts", "mail/subscription-match.ts",
    "mail/tracking-task-server.ts",
  ];
  const direct = readFileSync("src/lib/mcp/direct-call.ts", "utf8");
  const names = new Set<string>();
  // 書き込みの許可リスト（`*_WRITE_TOOLS`）と予定削除の確認。
  for (const [, list] of direct.matchAll(/_WRITE_TOOLS = \[([^\]]*)\]/g)) {
    for (const [, name] of list!.matchAll(/"([a-z_]+)"/g)) names.add(name!);
  }
  names.add("delete_event");
  // 読み取りの呼び出し。
  for (const file of files) {
    const source = readFileSync(`src/lib/${file}`, "utf8");
    for (const [, name] of source.matchAll(/(?:callToolJson|io\.read)\(\s*[\w.]+,\s*"([a-z_]+)"/g)) names.add(name!);
  }
  assert.ok(names.size >= 20, [...names].join(","));
  for (const name of names) assert.ok(Object.hasOwn(OLD_AIDE_NAMES, name), name);
});

test("読み替えの表（旧→新）と食い違わない", () => {
  for (const [current, old] of Object.entries(OLD_AIDE_NAMES)) {
    // 読み替えの表に載る旧名は、同じ今の名前へ向く。
    if (currentToolName(old) !== old) assert.equal(currentToolName(old), current, old);
  }
});
