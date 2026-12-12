import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  buildChoiceRequest,
  buildTitlePrompt,
  decideThread,
  findSentMessage,
  parseTitleReply,
  pickThreadExchanges,
  shareableText,
  THREAD_CANDIDATES,
  THREAD_TITLE_MAX,
} from "@/lib/chat-thread/core";
import type { HistoryMessage } from "@/lib/hermes/contract";
import { buildPrompt } from "@/lib/hermes/prompt-attachment";
import { focusItemId, initialChatState, prependTimeline } from "@/lib/hermes/stream-view";

const current = { id: "c", title: "旅行の持ち物" };
const others = [
  { id: "a", title: "部屋の掃除" },
  { id: "b", title: "読みたい本" },
];
const answer = (choice: string, probability: number) => ({
  answers: { thread: { type: "choice", choice, confidence: probability, probabilities: { [choice]: probability } } },
});

describe("テーマの判定（#1626）", () => {
  it("候補は直前の続き・他のテーマ・新しい話。テーマのidは送らない", () => {
    const request = buildChoiceRequest({ current, others, previousText: "前の発言", text: "今の発言" });
    assert.deepEqual(Object.keys(request.questions.thread.criteria), ["continue", "theme1", "theme2", "new"]);
    assert.deepEqual(request.state, { previous: "前の発言", current: "今の発言" });
    assert.ok(!JSON.stringify(request).includes('"c"'));
    const many = Array.from({ length: 20 }, (_, i) => ({ id: `t${i}`, title: `テーマ${i}` }));
    assert.equal(Object.keys(buildChoiceRequest({ current: null, others: many, previousText: null, text: "x" }).questions.thread.criteria).length, THREAD_CANDIDATES + 1);
  });

  it("確率が0.5以上なら選んだ答え、低ければ直前の続き", () => {
    assert.deepEqual(decideThread(answer("theme2", 0.9), current, others), { kind: "existing", id: "b" });
    assert.deepEqual(decideThread(answer("new", 0.5), current, others), { kind: "new" });
    assert.deepEqual(decideThread(answer("new", 0.49), current, others), { kind: "continue" });
    assert.deepEqual(decideThread(answer("theme9", 0.9), current, others), { kind: "continue" });
    assert.deepEqual(decideThread({ answers: {} }, current, others), { kind: "continue" });
    assert.deepEqual(decideThread(null, null, others), { kind: "new" });
  });

  it("個人情報らしき文字列を含む発言は外へ送らない", () => {
    assert.equal(shareableText("連絡先は taro@example.com です"), null);
    assert.equal(shareableText("  持ち物を\n考えて "), "持ち物を 考えて");
    assert.equal(Array.from(shareableText("あ".repeat(500)) ?? "").length, 300);
  });

  it("テーマ名は20字までに整え、個人情報らしき返答は使わない", () => {
    assert.equal(parseTitleReply("「旅行の持ち物」。\n説明"), "旅行の持ち物");
    assert.equal(Array.from(parseTitleReply("あ".repeat(30)) ?? "").length, THREAD_TITLE_MAX);
    assert.equal(parseTitleReply("あ".repeat(100)), null);
    assert.equal(parseTitleReply("taro@example.com の件"), null);
    assert.equal(parseTitleReply(""), null);
    assert.ok(buildTitlePrompt("x").includes("データ"));
  });
});

describe("発言の位置と抜き出し（#1626）", () => {
  const messages: HistoryMessage[] = [
    { role: "user", text: "旅行の持ち物を考えて", at: 1000 },
    { role: "assistant", text: "", at: 1100, tools: ["list_events"] },
    { role: "assistant", text: "傘を入れましょう", at: 1200 },
    { role: "user", text: buildPrompt(["注記（メール本文など）"], "掃除の予定を入れて"), at: 2000 },
    { role: "assistant", text: "入れました", at: 2100 },
    { role: "user", text: "傘は折りたたみで", at: 3000 },
    { role: "assistant", text: "はい", at: 3100 },
  ];

  it("送った発言の時刻と、直前の発言（注記は落とす）を引く", () => {
    assert.deepEqual(findSentMessage(messages, "傘は折りたたみで"), { at: 3000, previousText: "掃除の予定を入れて" });
    assert.deepEqual(findSentMessage(messages, "旅行の持ち物を考えて"), { at: 1000, previousText: null });
    assert.equal(findSentMessage(messages, "送っていない文"), null);
  });

  it("印のある発言と、次の発言までの返答だけを抜く", () => {
    assert.deepEqual(
      pickThreadExchanges(messages, new Set([1000, 3000])).map((m) => m.at),
      [1000, 1200, 3000, 3100],
    );
  });

  it("「会話の中で見る」は指定した時刻の発言へ移る。無ければ移らない", () => {
    const state = prependTimeline(
      initialChatState,
      [
        { type: "message", sessionId: "s", role: "user", text: "一つめ", at: 1000 },
        { type: "message", sessionId: "s", role: "user", text: "二つめ", at: 2000 },
      ],
      null,
    );
    assert.equal(focusItemId(state.items, "s", 1000), state.items[0].id);
    assert.equal(focusItemId(state.items, "s", 1500), null);
    assert.equal(focusItemId(state.items, "s"), state.items[1].id);
  });
});
