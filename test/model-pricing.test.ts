import assert from "node:assert/strict";
import { test } from "node:test";

import { estimateCostUsd, formatJpy, formatUsd, priceLabel, priceOf } from "../src/lib/model-pricing.ts";

const tokens = { inputTokens: 1_000_000, outputTokens: 1_000_000, cacheReadTokens: 1_000_000, cacheWriteTokens: 0 };

test("入力・出力・キャッシュ読み出しを単価で足す", () => {
  // gpt-6-sol: 2 + 10 + 0.2
  assert.equal(estimateCostUsd("gpt-6-sol", tokens), 12.2);
});

test("単価の無いモデルは null（推測しない）", () => {
  assert.equal(estimateCostUsd("gpt-6-astra", tokens), null);
  assert.equal(priceLabel("gpt-6-astra"), null);
});

test("完全一致を先に引き、日付付きIDは8桁の日付を除いて引く", () => {
  assert.equal(priceOf("claude-opus-5-5")?.input, 4);
  assert.equal(priceOf("claude-opus-5")?.input, 5);
  assert.equal(priceOf("claude-haiku-4-5-20251001")?.input, 1);
});

test("5.6の単価を引き、旧世代の単価に当たらない（#1823）", () => {
  const expected = {
    "claude-opus-5-6": { input: 4, output: 20, cacheWrite: 5, cacheRead: 0.2 },
    "claude-sonnet-5-6": { input: 2, output: 10, cacheWrite: 2.5, cacheRead: 0.1 },
    "claude-sonnet-5-5": { input: 2, output: 10, cacheWrite: 2.5, cacheRead: 0.1 },
  };
  for (const [model, price] of Object.entries(expected)) {
    assert.deepEqual(priceOf(model), price, model);
    assert.deepEqual(priceOf(`${model}-20261201`), price, model);
  }
});

test("一覧に無い版は、前の版の単価を流用せず null", () => {
  for (const model of ["claude-opus-5-7", "claude-sonnet-5-7-20270101", "claude-opus-5-mini", "gpt-6-sol-pro"]) {
    assert.equal(priceOf(model), null, model);
  }
});

test("金額の表記と円換算", () => {
  assert.equal(formatUsd(0), "$0");
  assert.equal(formatUsd(0.001), "<$0.01");
  assert.equal(formatUsd(0.616), "$0.62");
  assert.equal(formatUsd(12.4), "$12");
  assert.equal(formatJpy(4.2), "約¥630");
  assert.equal(priceLabel("gpt-6-luna"), "$0.1 / $0.5");
});
