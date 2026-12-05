import assert from "node:assert/strict";
import test from "node:test";

import { createTtlCache } from "../src/lib/ttl-cache.ts";

test("期限内だけ返す", () => {
  let now = 0;
  const cache = createTtlCache<number>(100, () => now);
  cache.begin("a")(3);
  assert.equal(cache.get("a"), 3);
  now = 100;
  assert.equal(cache.get("a"), undefined);
});

test("取得の途中で捨てた回の結果は覚えない", () => {
  const cache = createTtlCache<number>(100, () => 0);
  const stale = cache.begin("a");
  cache.forget("a");
  stale(5);
  assert.equal(cache.get("a"), undefined);
});

test("重なった取得は、後から始めた方の結果だけを覚える", () => {
  const cache = createTtlCache<number>(100, () => 0);
  const older = cache.begin("a");
  const newer = cache.begin("a");
  newer(1);
  older(9);
  assert.equal(cache.get("a"), 1);
});
