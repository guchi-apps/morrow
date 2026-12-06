import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { matchPreset, parseActivityAction, parseActivityCardEvent, parseActivityStatus, readActivityOutcome, startArgs, stopArgs } from "@/lib/activity/core";
import { applyEvent, initialChatState } from "@/lib/hermes/stream-view";
import { parseProposalEvent } from "@/lib/hermes/proposal-core";

const NAME = "mcp__morrow_propose__morrow_propose_action";
const presets = [
  { id: "p1", name: "睡眠" },
  { id: "p2", name: "風呂" },
];
const running = { title: "読書", startedAt: "2026-12-05T13:41:00.000Z", startedAtLocal: "2026-12-05T22:41" };

describe("活動記録カードの呼び出し（#1466）", () => {
  it("提案の道具の show_activity_card だけを読み、確認待ちの提案にはしない", () => {
    const args = { tool: "show_activity_card", args: { suggest: "睡眠", action: "start" }, summary: "記録" };
    assert.deepEqual(parseActivityCardEvent(NAME, args), { suggest: "睡眠", action: "start" });
    assert.deepEqual(parseActivityCardEvent(NAME, JSON.stringify({ tool: "show_activity_card" })), { suggest: null, action: "start" });
    assert.equal(parseProposalEvent(NAME, args), null);
    assert.equal(parseActivityCardEvent(NAME, { tool: "delete_event", args: {} }), null);
    assert.equal(parseActivityCardEvent("mcp__aide__start_activity", args), null);
  });

  it("同じターンの呼び直しは1枚にする", () => {
    const event = { type: "activity_card", data: { suggest: "睡眠", action: "start" } } as const;
    const state = applyEvent(applyEvent(initialChatState, event), event);
    assert.deepEqual(state.items.map((item) => item.kind), ["activity_card"]);
  });
});

describe("活動記録の状態と操作", () => {
  it("応答を読み、形が違えば「記録していない」と混ぜない", () => {
    assert.deepEqual(parseActivityStatus({ ok: true, running, presets }), { running, presets });
    assert.deepEqual(parseActivityStatus({ ok: true, running: null, presets: [] }), { running: null, presets: [] });
    assert.equal(parseActivityStatus({ ok: false, kind: "unavailable" }), null);
    assert.equal(parseActivityStatus({ ok: true, presets }), null);
    assert.equal(parseActivityStatus({ ok: true, running: {}, presets }), null);
  });

  it("手掛かりに合う項目を選ぶ", () => {
    assert.equal(matchPreset("睡眠", presets)?.id, "p1");
    assert.equal(matchPreset("お風呂", presets)?.id, "p2");
    assert.equal(matchPreset("移動", presets), null);
    assert.equal(matchPreset(null, presets), null);
  });

  it("カードが見せていた状態を、そのまま照合の値にして渡す", () => {
    const start = parseActivityAction({ action: "start", presetId: "p1", expected: null, key: "k-123456789" });
    assert.ok(start?.action === "start");
    assert.deepEqual(startArgs(start), { presetId: "p1", expectedTitle: null, expectedStartedAt: null, idempotencyKey: "k-123456789" });
    const stop = parseActivityAction({ action: "stop", expected: { title: "読書", startedAt: running.startedAt } });
    assert.ok(stop?.action === "stop");
    assert.deepEqual(stopArgs(stop), { expectedTitle: "読書", expectedStartedAt: running.startedAt });
    assert.equal(parseActivityAction({ action: "stop", expected: null }), null);
    assert.equal(parseActivityAction({ action: "start", presetId: "p1", key: "k-123456789" }), null);
    assert.equal(parseActivityAction({ action: "start", presetId: "p1", expected: null, key: "short" }), null);
    assert.equal(parseActivityAction(null), null);
  });

  it("失敗と結果不明を分ける", () => {
    assert.deepEqual(readActivityOutcome("start", { ok: true, status: "started", running, saved: {} }), { ok: true, message: "それまでの記録を保存して、「読書」の記録を始めました。" });
    assert.match((readActivityOutcome("start", { ok: true, status: "already_running", running }) as { message: string }).message, /何も変えていません/);
    const conflict = readActivityOutcome("stop", { ok: false, kind: "conflict" });
    assert.equal(conflict.ok === false && conflict.unknown, false);
    for (const response of [{ ok: false, kind: "result_unknown" }, {}, null]) {
      const outcome = readActivityOutcome("stop", response);
      assert.equal(outcome.ok === false && outcome.unknown, true);
    }
  });
});
