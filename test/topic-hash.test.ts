import assert from "node:assert/strict";
import { test } from "node:test";

import { isBackToPreviousTopic, parseTopicHash, topicHash } from "../src/lib/topic-hash.ts";

test("指定が無ければnull、段数が無い・壊れていれば1段目", () => {
  assert.equal(parseTopicHash(""), null);
  assert.equal(parseTopicHash("#x=1"), null);
  assert.deepEqual(parseTopicHash("#a=abc"), { id: "abc", step: 1 });
  assert.deepEqual(parseTopicHash("#a=abc&s=zz"), { id: "abc", step: 1 });
  assert.deepEqual(parseTopicHash(topicHash("a b&c", 3)), { id: "a b&c", step: 3 });
  assert.equal(topicHash("abc"), "#a=abc");
});

test("段数が減る移動だけを「前の記事へ戻った」とする（#1536）", () => {
  const first = parseTopicHash("#a=A");
  const second = parseTopicHash("#a=B&s=2");
  assert.equal(isBackToPreviousTopic(second, first), true);
  // 「進む」で詳細の履歴へ移る回
  assert.equal(isBackToPreviousTopic(null, first), false);
  assert.equal(isBackToPreviousTopic(first, second), false);
  // 一覧へ着いた回
  assert.equal(isBackToPreviousTopic(first, null), false);
});
