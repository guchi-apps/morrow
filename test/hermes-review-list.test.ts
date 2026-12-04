import assert from "node:assert/strict";
import { test } from "node:test";

import type { PendingMemory } from "../src/lib/hermes/memory-core.ts";
import { dropResolved, mergeReviews, resolveReview, reviewWording } from "../src/lib/hermes/review-list.ts";
import type { PendingSkill } from "../src/lib/hermes/skill-core.ts";

const memory = (id: string, createdAt: number): PendingMemory => ({ id, origin: "foreground", createdAt, summary: "", ops: [], complete: true });
const skill = (id: string, createdAt: number): PendingSkill => ({
  id,
  origin: "foreground",
  createdAt,
  summary: "",
  ops: [],
  diff: null,
  touchesBundled: false,
  complete: true,
});
const keys = (list: { key: string }[]) => list.map((item) => item.key);

test("記憶とスキルを作られた順に並べる", () => {
  const list = mergeReviews([], { memories: [memory("aaaaaaaa", 2)], skills: [skill("bbbbbbbb", 1)] });
  assert.deepEqual(keys(list), ["skill:bbbbbbbb", "memory:aaaaaaaa"]);
});

test("取れなかった種類は残し、取れた種類は消えた案を外す", () => {
  const first = mergeReviews([], { memories: [memory("aaaaaaaa", 1)], skills: [skill("bbbbbbbb", 2)] });
  assert.deepEqual(keys(mergeReviews(first, { memories: null, skills: [] })), ["memory:aaaaaaaa"]);
});

test("押した結果のカードは一覧から消えても残り、古い一覧で確認待ちへ戻らない。次の指示で片付ける", () => {
  const first = mergeReviews([], { memories: [memory("aaaaaaaa", 1)], skills: [] });
  const done = resolveReview(first, "memory:aaaaaaaa", "approve");
  for (const memories of [[], [memory("aaaaaaaa", 1)]]) {
    const next = mergeReviews(done, { memories, skills: [] });
    assert.deepEqual(next.map((item) => [item.key, item.resolved]), [["memory:aaaaaaaa", "approve"]]);
  }
  assert.deepEqual(dropResolved(done), []);
});

test("追加だけの案は保存、書き換え・削除は変更と呼ぶ", () => {
  assert.equal(reviewWording("memory", true, null).approveLabel, "保存する");
  assert.equal(reviewWording("skill", true, null).approveLabel, "登録する");
  assert.equal(reviewWording("memory", false, null).heading, "記憶を変更しますか？");
  assert.equal(reviewWording("memory", true, "discard").heading, "保存しませんでした");
});
