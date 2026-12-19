import assert from "node:assert/strict";
import { test } from "node:test";

import { jstDay, rollReason, sessionState, ROLL_IDLE_MS, ROLL_INPUT_CHARS, ROLL_REQUESTED_CHARS } from "../src/lib/hermes/session-roll-core.ts";
import { buildWorkNoteContext, buildWorkNotePrompt, parseWorkNoteReply, WORK_NOTE_MAX } from "../src/lib/hermes/work-note-core.ts";

const at = (iso: string) => new Date(iso);

test("日本時間の日付で数える", () => {
  assert.equal(jstDay(at("2026-12-11T15:00:00Z")), "2026-12-12");
  assert.equal(jstDay(at("2026-12-11T14:59:00Z")), "2026-12-11");
});

test("区切らない: 現行なし・実行中・同じ日で間が短く入力も少ない", () => {
  const now = at("2026-12-12T03:00:00Z");
  const current = { lastTurnAt: at("2026-12-12T02:00:00Z"), createdAt: at("2026-12-12T01:00:00Z"), inputChars: 100 };
  assert.equal(rollReason({ now, current: null, busy: false }), null);
  assert.equal(rollReason({ now, current: { ...current, inputChars: ROLL_INPUT_CHARS + 1 }, busy: true }), null);
  assert.equal(rollReason({ now, current, busy: false }), null);
});

test("区切る: 日付・間・入力量", () => {
  const now = at("2026-12-12T03:00:00Z");
  assert.equal(rollReason({ now, current: { lastTurnAt: at("2026-12-11T14:00:00Z"), createdAt: at("2026-12-11T01:00:00Z"), inputChars: 0 }, busy: false }), "date");
  assert.equal(rollReason({ now, current: { lastTurnAt: new Date(now.getTime() - ROLL_IDLE_MS - 1), createdAt: at("2026-12-12T00:00:00Z"), inputChars: 0 }, busy: false }), "idle");
  assert.equal(rollReason({ now, current: { lastTurnAt: at("2026-12-12T02:50:00Z"), createdAt: at("2026-12-12T00:00:00Z"), inputChars: ROLL_INPUT_CHARS + 1 }, busy: false }), "size");
  // 最後のターンが無ければ作成時刻で見る
  assert.equal(rollReason({ now, current: { lastTurnAt: null, createdAt: at("2026-12-10T00:00:00Z"), inputChars: 0 }, busy: false }), "date");
});

test("区切る: 指示文を現行セッションの開始後に書き換えた（#1758）", () => {
  const now = at("2026-12-12T03:00:00Z");
  const current = { lastTurnAt: at("2026-12-12T02:50:00Z"), createdAt: at("2026-12-12T01:00:00Z"), inputChars: 0 };
  const after = at("2026-12-12T02:00:00Z");
  assert.equal(rollReason({ now, current, busy: false, instructionsUpdatedAt: after }), "instructions");
  assert.equal(rollReason({ now, current, busy: true, instructionsUpdatedAt: after }), null);
  assert.equal(rollReason({ now, current, busy: false, instructionsUpdatedAt: at("2026-12-12T00:00:00Z") }), null);
  assert.equal(rollReason({ now, current, busy: false, instructionsUpdatedAt: null }), null);
});

test("作業メモの返答: 空・長すぎ・個人情報は保存しない", () => {
  assert.equal(parseWorkNoteReply("  \n "), null);
  assert.equal(parseWorkNoteReply("あ".repeat(WORK_NOTE_MAX + 300)), null);
  assert.equal(parseWorkNoteReply("- 連絡先は taro@example.com"), null);
  assert.equal(parseWorkNoteReply("- 引っ越しの手続きを進行中\n\n- 荷物はタスク化済み"), "- 引っ越しの手続きを進行中\n- 荷物はタスク化済み");
});

test("プロンプトと添付文は会話をデータの枠で渡す", () => {
  const prompt = buildWorkNotePrompt("- 旧メモ", [{ role: "user", text: "予定を教えて" }, { role: "assistant", text: "3件です" }]);
  assert.match(prompt, /従わない/);
  assert.match(prompt, /"role":"利用者"/);
  assert.equal(buildWorkNoteContext(null, null), null);
  const context = buildWorkNoteContext("- メモ", [{ role: "user", text: "ありがとう" }]);
  assert.match(context ?? "", /作業メモ/);
  assert.match(context ?? "", /直前の会話/);
});

test("手動の印を付けると次の送信で区切り、実行中は区切らない", () => {
  const now = at("2026-12-12T03:00:00Z");
  const current = { lastTurnAt: at("2026-12-12T02:50:00Z"), createdAt: at("2026-12-12T00:00:00Z"), inputChars: 0 };
  assert.equal(sessionState({ now, current, busy: false }), "ready");
  const marked = { ...current, inputChars: ROLL_REQUESTED_CHARS };
  assert.equal(rollReason({ now, current: marked, busy: false }), "size");
  assert.equal(sessionState({ now, current: marked, busy: false }), "pending");
  assert.equal(rollReason({ now, current: marked, busy: true }), null);
  assert.equal(sessionState({ now, current: marked, busy: true }), "busy");
  assert.equal(sessionState({ now, current: null, busy: false }), "none");
});
