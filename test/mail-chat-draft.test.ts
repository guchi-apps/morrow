import assert from "node:assert/strict";
import { test } from "node:test";

import { peekMailChatDraft, saveMailChatDraft, takeMailChatDraft } from "../src/lib/hermes/mail-chat-draft.ts";

const items = new Map<string, string>();
Object.assign(globalThis, {
  window: {
    sessionStorage: {
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => void items.set(key, value),
      removeItem: (key: string) => void items.delete(key),
    },
  },
});

test("表示用の読み取りは控えを消さず、件名・差出人も返す（#1356）", () => {
  saveMailChatDraft("m1", "タスクを追加", { subject: "件名", from: "a@example.com" });
  assert.deepEqual(peekMailChatDraft("m1"), { text: "タスクを追加", subject: "件名", from: "a@example.com" });
  assert.equal(takeMailChatDraft("m1"), "タスクを追加");
  assert.equal(takeMailChatDraft("m1"), null);
  assert.equal(peekMailChatDraft("m1"), null);
});

test("別のメールの控えは表示しない", () => {
  saveMailChatDraft("m1", "タスクを追加");
  assert.equal(peekMailChatDraft("m2"), null);
  assert.equal(takeMailChatDraft("m1"), "タスクを追加");
});
