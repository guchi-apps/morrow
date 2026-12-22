/**
 * 自宅の地点を覚えておく判定（#1116）。AIDEが止まっていても前回の地点で予報を作れること。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { chooseHomeLocation, HOME_LOCATION_TTL_MS } from "../src/lib/dashboard/home-location-core.ts";

const ISHINOMAKI = { name: "石巻市", latitude: 38.43, longitude: 141.30 };
const NOW = Date.UTC(2026, 10, 22);

describe("chooseHomeLocation", () => {
  it("座標つきで読めたらそれを使う（覚えているものより新しい）", () => {
    const fresh = { name: "塩竈市", latitude: 38.31, longitude: 140.96 };
    assert.deepEqual(chooseHomeLocation(fresh, { location: ISHINOMAKI, at: NOW - 1000 }, NOW), fresh);
  });

  it("AIDEから読めなかった（null）ときは覚えている地点を使う", () => {
    assert.deepEqual(chooseHomeLocation(null, { location: ISHINOMAKI, at: NOW - 1000 }, NOW), ISHINOMAKI);
  });

  it("名前だけの応答では座標を失わない", () => {
    const nameOnly = { name: "石巻市", latitude: null, longitude: null };
    assert.deepEqual(chooseHomeLocation(nameOnly, { location: ISHINOMAKI, at: NOW }, NOW), ISHINOMAKI);
  });

  it("覚えているものが期限を過ぎたら使わない", () => {
    assert.equal(chooseHomeLocation(null, { location: ISHINOMAKI, at: NOW - HOME_LOCATION_TTL_MS }, NOW), null);
  });

  it("何も無ければ読めたもの（null）のまま", () => {
    assert.equal(chooseHomeLocation(null, undefined, NOW), null);
  });
});
