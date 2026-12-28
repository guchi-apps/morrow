import assert from "node:assert/strict";
import { test } from "node:test";

import { IMAGE_ONLY_TEXT } from "../src/lib/hermes/image-core.ts";
import { canAutoSend, mergedText, QUEUE_TEXT_MAX, takeBatch, type QueuedMessage } from "../src/lib/hermes/send-queue-core.ts";
import { loadSendQueue, saveSendQueue } from "../src/lib/hermes/session-memory.ts";

let id = 0;
const message = (text: string, extra: Partial<QueuedMessage> = {}): QueuedMessage => ({ id: ++id, text, images: [], issueImages: false, mail: null, spokenAt: 1, ...extra });

test("順番待ちは1回の発言にまとめる", () => {
  const { batch, rest } = takeBatch([message("16時半に着きたい"), message("改札の前で")]);
  assert.equal(batch.length, 2);
  assert.equal(rest.length, 0);
  assert.equal(mergedText(batch), "16時半に着きたい\n改札の前で");
});

test("画像だけの発言は既定の指示にする", () => {
  assert.equal(mergedText([message("", { images: [1] })]), IMAGE_ONLY_TEXT);
});

test("画像の上限を超える分は次の回に回す", () => {
  const { batch, rest } = takeBatch([message("a", { images: [1, 2, 3] }), message("b", { images: [4, 5] })]);
  assert.equal(batch.length, 1);
  assert.equal(rest.length, 1);
});

test("「Issueに貼る」が違う画像つきの発言はまとめない（画像の無い発言は混ぜてよい）", () => {
  assert.equal(takeBatch([message("a", { images: [1], issueImages: true }), message("b", { images: [2] })]).batch.length, 1);
  assert.equal(takeBatch([message("a", { images: [1], issueImages: true }), message("b"), message("c", { images: [2], issueImages: true })]).batch.length, 3);
});

test("まとめた文が上限を超える分・添えるメールが違う分は次の回に回す", () => {
  assert.equal(takeBatch([message("a".repeat(QUEUE_TEXT_MAX - 1)), message("bb")]).batch.length, 1);
  assert.equal(takeBatch([message("a", { mail: { id: "m1" } }), message("b")]).batch.length, 1);
});

test("自動で送るのは、直前のターンが正常に完了した回だけ", () => {
  const ready = { queued: 1, held: false, busy: false, restoring: false, turnEnd: "complete" as const };
  assert.equal(canAutoSend(ready), true);
  for (const change of [{ queued: 0 }, { held: true }, { busy: true }, { restoring: true }, { turnEnd: "interrupted" as const }, { turnEnd: "error" as const }, { turnEnd: null }]) {
    assert.equal(canAutoSend({ ...ready, ...change }), false);
  }
});

test("順番待ちの控えは、同じ利用者だけが読める", () => {
  saveSendQueue("user-a", [message("a")], true);
  assert.equal(loadSendQueue("user-a").items.length, 1);
  assert.equal(loadSendQueue("user-a").held, true);
  assert.equal(loadSendQueue("user-b").items.length, 0);
  saveSendQueue("user-a", [], false);
  assert.equal(loadSendQueue("user-a").items.length, 0);
});
