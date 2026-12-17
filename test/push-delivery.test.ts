import assert from "node:assert/strict";
import { test } from "node:test";

import { combineDeliveries, PushDeliveryError, type Delivery } from "@/lib/push/delivery-core";

const ok = (delivered: number, failed = 0): PromiseSettledResult<Delivery> => ({ status: "fulfilled", value: { delivered, failed } });
const thrown = (reason: unknown): PromiseSettledResult<Delivery> => ({ status: "rejected", reason });

test("届いた件数を合算する", () => {
  assert.equal(combineDeliveries([ok(2), ok(1)]), 3);
});

test("片方の経路が例外でも、もう片方が届いていれば投げない", () => {
  assert.equal(combineDeliveries([thrown(new Error("findMany")), ok(1)], { throwOnTotalFailure: true }), 1);
});

test("一部の端末だけ失敗した回は投げない", () => {
  assert.equal(combineDeliveries([ok(1, 2), ok(0, 1)], { throwOnTotalFailure: true }), 1);
});

test("1台も届かず経路が例外なら、その例外を投げる", () => {
  const error = new Error("findMany");
  assert.throws(() => combineDeliveries([thrown(error), ok(0)]), (caught) => caught === error);
});

test("全端末への送信失敗は、指定した送信だけ投げる", () => {
  assert.throws(() => combineDeliveries([ok(0, 1), ok(0, 1)], { throwOnTotalFailure: true }), PushDeliveryError);
  assert.equal(combineDeliveries([ok(0, 1), ok(0, 1)]), 0);
});

test("送る端末が無い回は失敗にしない", () => {
  assert.equal(combineDeliveries([ok(0), ok(0)], { throwOnTotalFailure: true }), 0);
});
