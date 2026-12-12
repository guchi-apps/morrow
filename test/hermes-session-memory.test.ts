import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  clearChatSnapshot,
  loadChatSnapshot,
  saveChatSnapshot,
  saveUnsentText,
  takeUnsentText,
} from "@/lib/hermes/session-memory";
import { buildPrompt, stripAttachments } from "@/lib/hermes/prompt-attachment";
import { addNotice, applyEvent, initialChatState, restoreFromHistory, startTurn, type ChatState } from "@/lib/hermes/stream-view";

describe("チャットの控えと履歴の復元（#929・#976）", () => {
  it("履歴を発言の並びへ戻す（空の発言は捨て、0件ならidだけ持つ）", () => {
    const restored = restoreFromHistory(initialChatState, "sess-1", [
      { role: "user", text: "予定は？" },
      { role: "assistant", text: "  " },
      { role: "assistant", text: "10時です" },
    ]);
    assert.equal(restored.sessionId, "sess-1");
    assert.deepEqual(
      restored.items.map((i) => i.kind),
      ["user", "assistant"],
    );
    const empty = restoreFromHistory(initialChatState, "sess-2", []);
    assert.equal(empty.items.length, 0);
    assert.equal(empty.sessionId, "sess-2");
  });

  it("Morrowが足した注記・メール本文は復元で落とし、入力部分だけ出す", () => {
    const sent = buildPrompt(["確認待ちの伝達", "メール本文"], "返信どうする？");
    assert.equal(stripAttachments(sent), "返信どうする？");
    assert.equal(buildPrompt([null, ""], "そのまま"), "そのまま");
    assert.equal(stripAttachments("区切りなし"), "区切りなし");
    assert.equal(stripAttachments("前<!--morrow-context-->閉じていない"), "前");
    const restored = restoreFromHistory(initialChatState, "s", [{ role: "user", text: sent }]);
    assert.deepEqual(restored.items.map((i) => (i.kind === "user" ? i.text : null)), ["返信どうする？"]);
  });

  it("画面遷移の控えは同じ利用者だけが読め、実行中の印と答えを待つ承認は落とす（#976）", () => {
    clearChatSnapshot();
    let state = { ...restoreFromHistory(initialChatState, "sess-1", [{ role: "user", text: "予定は？" }]), older: null } as ChatState;
    state = startTurn(state, "続き");
    state = applyEvent(state, { type: "approval", data: { requestId: "r1", command: "x", description: null } } as never);
    state = addNotice(state, "info", "メモ");
    saveChatSnapshot("u1", state);
    const loaded = loadChatSnapshot("u1");
    assert.ok(loaded);
    assert.equal(loaded.running, false);
    assert.equal(loaded.sessionId, "sess-1");
    assert.equal(loaded.items.some((i) => i.kind === "approval"), false);
    assert.equal(loaded.items.filter((i) => i.kind === "user").length, 2);
    assert.equal(loadChatSnapshot("u2"), null);
    clearChatSnapshot();
    assert.equal(loadChatSnapshot("u1"), null);
  });

  it("会話が空・セッションidが無い・過去を読み終えていない状態は控えない", () => {
    clearChatSnapshot();
    saveChatSnapshot("u1", initialChatState);
    saveChatSnapshot("u1", addNotice(initialChatState, "info", "x"));
    saveChatSnapshot("u1", restoreFromHistory(initialChatState, "sess-1", [{ role: "user", text: "予定は？" }]));
    assert.equal(loadChatSnapshot("u1"), null);
  });
});

describe("送信の準備中に離れた指示の控え（#1376）", () => {
  it("取り出すと消え、別の利用者には渡さない", () => {
    saveUnsentText("u1", "明日の予定を教えて");
    assert.equal(takeUnsentText("u1"), "明日の予定を教えて");
    assert.equal(takeUnsentText("u1"), null);
    saveUnsentText("u1", "明日の予定を教えて");
    assert.equal(takeUnsentText("u2"), null);
    assert.equal(takeUnsentText("u1"), null);
  });

  it("空の文は控えない", () => {
    saveUnsentText("u1", "  ");
    assert.equal(takeUnsentText("u1"), null);
  });
});
