import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseProposalEvent } from "@/lib/hermes/proposal-core";
import { applyEvent, initialChatState } from "@/lib/hermes/stream-view";
import { elapsedOf, keptStopwatch, parseStopwatchCardEvent, readStopwatch, resumeStopwatch, startStopwatch, stopStopwatch, stopwatchLabel } from "@/lib/stopwatch/core";

const NAME = "mcp__morrow_propose__morrow_propose_action";

describe("ストップウォッチカード（#1846）", () => {
  it("show_stopwatch_card だけを読み、確認待ちの提案にはしない", () => {
    const args = { tool: "show_stopwatch_card", args: {} };
    assert.deepEqual(parseStopwatchCardEvent(NAME, args), { action: "start" });
    assert.deepEqual(parseStopwatchCardEvent(NAME, JSON.stringify({ ...args, args: { action: "show" } })), { action: "show" });
    assert.equal(parseStopwatchCardEvent(NAME, { tool: "show_timer_card" }), null);
    assert.equal(parseProposalEvent(NAME, args), null);
  });

  it("同じターンの呼び直しは1枚", () => {
    const event = { type: "stopwatch_card", data: { action: "start" } } as const;
    assert.equal([event, event].reduce(applyEvent, initialChatState).items.length, 1);
  });

  it("起点から数え、停止中は進まず、再開で続きから数える", () => {
    const started = startStopwatch(1_000);
    assert.equal(elapsedOf(started, 9_000), 8_000);
    const stopped = stopStopwatch(started, 9_000);
    assert.equal(elapsedOf(stopped, 100_000), 8_000);
    assert.equal(elapsedOf(resumeStopwatch(stopped, 100_000), 102_000), 10_000);
  });

  it("残っている計測は、計測中でも停止中でも自動では上書きしない（#1851）", () => {
    assert.equal(keptStopwatch(null), null);
    assert.equal(keptStopwatch(startStopwatch(1_000)), "running");
    assert.equal(keptStopwatch(stopStopwatch(startStopwatch(1_000), 9_000)), "stopped");
  });

  it("保存した値を読み、壊れた値は捨てる", () => {
    assert.deepEqual(readStopwatch(JSON.stringify(startStopwatch(5))), { elapsedMs: 0, runningSince: 5 });
    for (const text of [null, "", "{", '{"elapsedMs":-1,"runningSince":null}', '{"elapsedMs":0}']) assert.equal(readStopwatch(text), null);
  });

  it("表示は10分の1秒まで", () => {
    assert.equal(stopwatchLabel(5_340), "0:05.3");
    assert.equal(stopwatchLabel(3_723_400), "1:02:03.4");
  });
});
