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
  timerClockLabel,
  timerLengthLabel,
  timerRemainingRatio,
  timerRemainingSeconds,
  timerUnavailableText,
} from "@/lib/timer/core";
import { STARTED_TIMERS_KEY, markStartedTimer, startedTimerOf, unmarkStartedTimer } from "@/lib/timer/started";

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
  it("ロック画面の残り時間は、印を返すアプリだけで案内する", () => {
    assert.equal(readNativeAlarmStatus({ available: true, timers: [], timerActivity: true }).timerActivity, true);
    assert.equal(readNativeAlarmStatus({ available: true, timers: [] }).timerActivity, false);
  });

  it("タイマーはidと秒数で読み、読めない値は捨てる。古い殻は timersSupported が false", () => {
    assert.deepEqual(
      readNativeAlarmStatus({
        available: true,
        authorization: "authorized",
        alarms: [],
        timers: [{ id: "t1", seconds: 180 }, { id: 2, seconds: 10 }, { id: "t2", seconds: 0 }],
      }),
      { available: true, authorization: "authorized", alarms: [], timers: [{ id: "t1", seconds: 180 }], timersSupported: true, timerActivity: false, watch: null },
    );
    // 古い殻は timers を返さない（タイマーの口が無い）
    assert.deepEqual(readNativeAlarmStatus({ available: true, authorization: "authorized", alarms: [] }), {
      available: true,
      authorization: "authorized",
      alarms: [],
      timers: [],
      timersSupported: false, timerActivity: false, watch: null,
    });
  });

  it("使えない理由は、古いアプリ・iOS 26より前・ブラウザで分ける", () => {
    assert.match(timerUnavailableText(true, true), /iOS 26以降が必要/);
    assert.match(timerUnavailableText(false, true), /アプリを更新/);
    assert.match(timerUnavailableText(false, false), /iPhoneアプリ/);
  });
});

describe("開始した印（#1681）", () => {
  function fakeStorage() {
    const values = new Map<string, string>();
    return {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => void values.set(key, value),
      values,
    };
  }

  it("カードのidごとに覚え、取り消しで外し、24時間を過ぎた印は捨てる", () => {
    const storage = fakeStorage();
    markStartedTimer("card-a", "timer-a", 1000, storage);
    assert.equal(startedTimerOf("card-a", 2000, storage), "timer-a");
    assert.equal(startedTimerOf("card-b", 2000, storage), null);
    assert.equal(startedTimerOf(undefined, 2000, storage), null);
    unmarkStartedTimer("timer-a", 3000, storage);
    assert.equal(startedTimerOf("card-a", 3000, storage), null);
    markStartedTimer("card-c", "timer-c", 1000, storage);
    assert.equal(startedTimerOf("card-c", 1000 + 24 * 60 * 60 * 1000 + 1, storage), null);
  });

  it("別のカードから取り消しても、開始したカードの印が外れる（#1685）", () => {
    const storage = fakeStorage();
    markStartedTimer("card-e", "timer-e", 1000, storage);
    markStartedTimer("card-f", "timer-f", 1000, storage);
    unmarkStartedTimer("timer-e", 2000, storage);
    assert.equal(startedTimerOf("card-e", 2000, storage), null);
    assert.equal(startedTimerOf("card-f", 2000, storage), "timer-f");
  });

  it("保存した値が壊れていても読め、保存できなければメモリで覚える", () => {
    const broken = fakeStorage();
    broken.values.set(STARTED_TIMERS_KEY, "{壊れた");
    assert.equal(startedTimerOf("card-x", 1000, broken), null);
    markStartedTimer("card-d", "timer-d", 1000, null);
    assert.equal(startedTimerOf("card-d", 2000, null), "timer-d");
  });
});

describe("残り時間の表示（#1692）", () => {
  it("殻が返す終了時刻を読み、無い・読めない値は持たない", () => {
    const status = readNativeAlarmStatus({
      available: true,
      authorization: "authorized",
      alarms: [],
      timers: [{ id: "t1", seconds: 180, endsAt: 1_000_000 }, { id: "t2", seconds: 60, endsAt: "x" }],
    });
    assert.deepEqual(status.timers, [{ id: "t1", seconds: 180, endsAt: 1_000_000 }, { id: "t2", seconds: 60 }]);
  });

  it("残り秒は切り上げで、過ぎたら0", () => {
    assert.equal(timerRemainingSeconds(180_000, 0), 180);
    assert.equal(timerRemainingSeconds(180_000, 179_001), 1);
    assert.equal(timerRemainingSeconds(180_000, 200_000), 0);
    assert.equal(timerRemainingRatio(180_000, 180, 90_000), 0.5);
    assert.equal(timerRemainingRatio(180_000, 180, 200_000), 0);
  });

  it("数え下げの表示", () => {
    assert.equal(timerClockLabel(5), "0:05");
    assert.equal(timerClockLabel(167), "2:47");
    assert.equal(timerClockLabel(3723), "1:02:03");
  });
});
