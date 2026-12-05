import assert from "node:assert/strict";
import { test } from "node:test";
import { diffLevel } from "../src/lib/dashboard/temperature-diff.ts";

test("5段階の境界", () => {
  assert.equal(diffLevel(5), "much-warmer");
  assert.equal(diffLevel(4.9), "warmer");
  assert.equal(diffLevel(1.1), "warmer");
  assert.equal(diffLevel(1), "same");
  assert.equal(diffLevel(-1), "same");
  assert.equal(diffLevel(-1.1), "colder");
  assert.equal(diffLevel(-4.9), "colder");
  assert.equal(diffLevel(-5), "much-colder");
});
