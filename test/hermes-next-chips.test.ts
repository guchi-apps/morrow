import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { NEXT_CHIP_MAX, NEXT_CHIP_TEXTS, nextChipsOf } from "@/lib/hermes/next-chips-core";
import { applyEventAt, initialChatState, startTurn, type ChatState, type RelayEvent } from "@/lib/hermes/stream-view";
import { mentionsToday } from "@/lib/hermes/today-context-core";
import { mentionsWeather } from "@/lib/weather/chat-context-core";

function turn(text: string, events: RelayEvent[], base: ChatState = initialChatState): ChatState {
  let state = startTurn(base, text, 0);
  for (const event of events) state = applyEventAt(state, event, 1);
  return state;
}

const tool = (name: string, ok = true): RelayEvent[] => [
  { type: "tool.start", data: { name, args: {} } } as RelayEvent,
  { type: "tool.complete", data: { name, result: ok ? { ok: true } : { ok: false, reason: "失敗" } } } as RelayEvent,
];
const reply = (text = "今日は予定が2件あります。"): RelayEvent => ({ type: "message.complete", data: { text } });

describe("返答ごとの次に頼めそうなこと（#1548）", () => {
  it("予定を見た返答の下に、続きのチップを最大3つ出す", () => {
    const state = turn("今日の予定は？", [...tool("mcp_aide_list_events"), reply()]);
    const result = nextChipsOf(state);
    assert.ok(result);
    assert.deepEqual(result.chips, [NEXT_CHIP_TEXTS.tomorrow, NEXT_CHIP_TEXTS.week, NEXT_CHIP_TEXTS.todayTasks]);
    const anchor = state.items.find((item) => item.id === result.anchorId);
    assert.equal(anchor?.kind, "assistant");
  });

  it("話題が複数なら各話題から1つずつ取り、上限を超えない", () => {
    const state = turn("予定とタスクと買い物", [...tool("list_events"), ...tool("create_task"), ...tool("add_shopping_item"), reply()]);
    const chips = nextChipsOf(state)?.chips ?? [];
    assert.equal(chips.length, NEXT_CHIP_MAX);
    assert.deepEqual(chips, [NEXT_CHIP_TEXTS.tomorrow, NEXT_CHIP_TEXTS.todayTasks, NEXT_CHIP_TEXTS.shopping]);
  });

  it("道具も注記も無い2回目（添えた値から答えた回）は、発言の明示の語で決める", () => {
    const first = turn("今日の予定は？", [...tool("list_events"), reply()]);
    const second = turn(NEXT_CHIP_TEXTS.tomorrow, [reply("明日は1件です。")], first);
    const chips = nextChipsOf(second)?.chips ?? [];
    assert.ok(chips.length > 0);
    // 今送った文と同じチップは出さない
    assert.ok(!chips.includes(NEXT_CHIP_TEXTS.tomorrow));
  });

  it("時の語や「寒い」だけの雑談には出さない（計画レビューG1）", () => {
    for (const text of ["今日は疲れた", "明日も頑張ろう", "寒いね"]) {
      // 注記は付きうる文（キーワードだけで付く）
      assert.ok(mentionsToday(text) || mentionsWeather(text), text);
      assert.equal(nextChipsOf(turn(text, [reply("お疲れさまです。")])), null, text);
    }
  });

  it("失敗・中断・道具の失敗・確認待ちでは出さない", () => {
    const ask = "今日の予定は？";
    assert.equal(nextChipsOf(turn(ask, [...tool("list_events"), { type: "message.complete", data: { text: "失敗", status: "error" } }])), null);
    assert.equal(nextChipsOf(turn(ask, [...tool("list_events"), { type: "message.complete", data: { text: "途中", status: "interrupted" } }])), null);
    assert.equal(nextChipsOf(turn(ask, [...tool("list_events"), { type: "error", data: { message: "落ちました" } } as RelayEvent])), null);
    assert.equal(nextChipsOf(turn(ask, [...tool("list_events", false), reply()])), null);
    const clarify = { type: "clarify", data: { requestId: "r1", questions: [{ question: "どちら？", choices: ["A", "B"] }] } } as RelayEvent;
    assert.equal(nextChipsOf(turn(ask, [clarify, reply()])), null);
  });

  it("実行中・返答の本文が無い回は出さない", () => {
    assert.equal(nextChipsOf(turn("今日の予定は？", tool("list_events"))), null);
    assert.equal(nextChipsOf(turn("今日の予定は？", [...tool("list_events"), { type: "message.complete", data: { text: null } }])), null);
  });

  it("完了の status は complete・無しのどちらでも出す", () => {
    const state = turn("今日の予定は？", [...tool("list_events"), { type: "message.complete", data: { text: "2件です", status: "complete" } }]);
    assert.ok(nextChipsOf(state));
  });

  it("チップは、秘書が道具か添える値・会話で答えられる文だけ", () => {
    for (const text of Object.values(NEXT_CHIP_TEXTS)) {
      const answerable = mentionsToday(text) || mentionsWeather(text) || /買い物リスト/.test(text) || text === NEXT_CHIP_TEXTS.mailSummary;
      assert.ok(answerable, text);
    }
  });
});
