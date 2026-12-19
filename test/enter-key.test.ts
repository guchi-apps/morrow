import assert from "node:assert/strict";
import { test } from "node:test";

import { shouldSendOnEnter } from "../src/lib/enter-key.ts";

const enter = { key: "Enter", shiftKey: false, isComposing: false };

test("PCでは Enter で送信する", () => {
  assert.equal(shouldSendOnEnter(enter, false), true);
});

test("タッチが主な端末では Enter を改行のままにする", () => {
  assert.equal(shouldSendOnEnter(enter, true), false);
});

test("Shift+Enter・変換中・ほかのキーは送信しない", () => {
  assert.equal(shouldSendOnEnter({ ...enter, shiftKey: true }, false), false);
  assert.equal(shouldSendOnEnter({ ...enter, isComposing: true }, false), false);
  assert.equal(shouldSendOnEnter({ ...enter, key: "a" }, false), false);
});
