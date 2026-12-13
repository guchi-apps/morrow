import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseActivityCardEvent } from "@/lib/activity/core";
import { parseAlarmCardEvent, readNativeAlarmStatus } from "@/lib/alarm/core";
import { parseProposalEvent } from "@/lib/hermes/proposal-core";
import { applyEvent, initialChatState } from "@/lib/hermes/stream-view";
import {
  TIMER_MAX_SECONDS,
  parseTimerCardEvent,
  resolveTimerTarget,
  timerLengthLabel,
  timerUnavailableText,
} from "@/lib/timer/core";

const NAME = "mcp__morrow_propose__morrow_propose_action";

describe("タイマーカードの呼び出し（#1674）", () => {
  it("提案の道具の show_timer_card だけを読み、確認待ちの提案・ほかのカードにはしない", () => {
    const args = { tool: "show_timer_card", args: { seconds: 180, label: "ゆで卵" }, summary: "タイマー" };
    assert.deepEqual(parseTimerCardEvent(NAME, args), { seconds: 180, label: "ゆで卵", error: null });
    assert.deepEqual(parseTimerCardEvent(NAME, JSON.stringify({ tool: "show_timer_card", args: { seconds: "90" } })), {
      seconds: 90,
      label: null,
      error: null,
    });
    assert.equal(parseProposalEvent(NAME, args), null);
    assert.equal(parseActivityCardEvent(NAME, args), null);
    assert.equal(parseAlarmCardEvent(NAME, args), null);
    assert.equal(parseTimerCardEvent(NAME, { tool: "show_alarm_card", args: {} }), null);
    assert.equal(parseTimerCardEvent("mcp__aide__create_event", args), null);
  });

  it("秒数の指定が無ければ一覧だけのカード（null）", () => {
    assert.deepEqual(parseTimerCardEvent(NAME, { tool: "show_timer_card", args: {} }), { seconds: null, label: null, error: null });
    assert.deepEqual(parseTimerCardEvent(NAME, { tool: "show_timer_card" }), { seconds: null, label: null, error: null });
    assert.deepEqual(parseTimerCardEvent(NAME, { tool: "show_timer_card", args: { seconds: "" } }), {
      seconds: null,
      label: null,
      error: null,
    });
    assert.deepEqual(resolveTimerTarget({ seconds: null, label: null, error: null }), { ok: false, reason: "no_seconds" });
  });

  it("読めない秒数・24時間超は理由を持つ（近い値に丸めない）", () => {
    assert.deepEqual(parseTimerCardEvent(NAME, { tool: "show_timer_card", args: { seconds: "3分" } }), {
      seconds: 0,
      label: null,
      error: "unreadable",
    });
    assert.deepEqual(parseTimerCardEvent(NAME, { tool: "show_timer_card", args: { seconds: 0 } }), {
      seconds: 0,
      label: null,
      error: "unreadable",
    });
    assert.deepEqual(parseTimerCardEvent(NAME, { tool: "show_timer_card", args: { seconds: 90.5 } }), {
      seconds: 0,
      label: null,
      error: "unreadable",
    });
    assert.deepEqual(parseTimerCardEvent(NAME, { tool: "show_timer_card", args: { seconds: TIMER_MAX_SECONDS + 1 } }), {
      seconds: 0,
      label: null,
      error: "too_long",
    });
  });

  it("秒数の境界は1秒と24時間", () => {
    assert.deepEqual(resolveTimerTarget({ seconds: 1, label: null, error: null }), { ok: true, seconds: 1, label: "タイマー" });
    assert.deepEqual(resolveTimerTarget({ seconds: TIMER_MAX_SECONDS, label: "煮込み", error: null }), {
      ok: true,
      seconds: TIMER_MAX_SECONDS,
      label: "煮込み",
    });
    assert.deepEqual(resolveTimerTarget({ seconds: 0, label: null, error: "unreadable" }), { ok: false, reason: "unreadable" });
    assert.deepEqual(resolveTimerTarget({ seconds: 0, label: null, error: "too_long" }), { ok: false, reason: "too_long" });
  });

  it("同じターンの同じ秒数は1枚、別の秒数は並べる", () => {
    const a = { type: "timer_card", data: { seconds: 180, label: null, error: null } } as const;
    const b = { type: "timer_card", data: { seconds: 300, label: null, error: null } } as const;
    const state = [a, a, b].reduce(applyEvent, initialChatState);
    assert.deepEqual(state.items.map((item) => item.kind), ["timer_card", "timer_card"]);
  });
});

describe("タイマーの長さの表記（#1674）", () => {
  it("秒・分・時間を組み合わせる", () => {
    assert.equal(timerLengthLabel(45), "45秒");
    assert.equal(timerLengthLabel(180), "3分");
    assert.equal(timerLengthLabel(90), "1分30秒");
    assert.equal(timerLengthLabel(3600), "1時間");
    assert.equal(timerLengthLabel(3661), "1時間1分1秒");
    assert.equal(timerLengthLabel(TIMER_MAX_SECONDS), "24時間");
  });
});

describe("殻の口のタイマー一覧（#1674）", () => {
  it("タイマーはidと秒数で読み、読めない値は捨てる。古い殻は timersSupported が false", () => {
    assert.deepEqual(
      readNativeAlarmStatus({
        available: true,
        authorization: "authorized",
        alarms: [],
        timers: [{ id: "t1", seconds: 180 }, { id: 2, seconds: 10 }, { id: "t2", seconds: 0 }],
      }),
      { available: true, authorization: "authorized", alarms: [], timers: [{ id: "t1", seconds: 180 }], timersSupported: true },
    );
    // 古い殻は timers を返さない（タイマーの口が無い）
    assert.deepEqual(readNativeAlarmStatus({ available: true, authorization: "authorized", alarms: [] }), {
      available: true,
      authorization: "authorized",
      alarms: [],
      timers: [],
      timersSupported: false,
    });
  });

  it("使えない理由は、古いアプリ・iOS 26より前・ブラウザで分ける", () => {
    assert.match(timerUnavailableText(true, true), /iOS 26以降が必要/);
    assert.match(timerUnavailableText(false, true), /アプリを更新/);
    assert.match(timerUnavailableText(false, false), /iPhoneアプリ/);
  });
});
