/**
 * 天気ページ（#695）の地点の入力検証・URLの往復・市町村の候補の選び方。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { cleanPlaceName, findRegisteredPlace, hereFromQuery, hereHref, parsePlaceInput, placeFromQuery, shouldAutoLocate, weatherHref, withoutHomeDuplicates } from "../src/lib/weather/place-input.ts";
import { municipalityCandidates } from "../src/lib/weather/rain-check.ts";

describe("parsePlaceInput", () => {
  it("座標を小数2桁に丸め、名前の空白・改行を畳む", () => {
    assert.deepEqual(parsePlaceInput({ name: " 三条市\n ", latitude: 37.6361234, longitude: 138.9612 }), {
      name: "三条市",
      latitude: 37.64,
      longitude: 138.96,
    });
  });
  it("名前が空・座標が範囲外・数値でないものは落とす", () => {
    assert.equal(parsePlaceInput({ name: "  ", latitude: 35, longitude: 135 }), null);
    assert.equal(parsePlaceInput({ name: "x", latitude: 91, longitude: 135 }), null);
    assert.equal(parsePlaceInput({ name: "x", latitude: "35", longitude: 135 }), null);
    assert.equal(parsePlaceInput({ name: "x", latitude: 35, longitude: Number.NaN }), null);
  });
  it("名前は40文字で切る", () => {
    assert.equal(cleanPlaceName("あ".repeat(60)).length, 40);
  });
});

describe("weatherHref / placeFromQuery", () => {
  it("URLに載せた地点を読み戻せる（日付は付けない形と付ける形）", () => {
    const place = { name: "燕市", latitude: 37.67, longitude: 138.88 };
    const href = weatherHref(place, "2026-11-09");
    const params = Object.fromEntries(new URL(href, "http://x").searchParams);
    assert.equal(params.d, "2026-11-09");
    assert.deepEqual(placeFromQuery(params), place);
    assert.equal(new URL(weatherHref(place), "http://x").searchParams.has("d"), false);
  });
  it("座標が読めない・欠けていれば null", () => {
    assert.equal(placeFromQuery({ n: "x", lat: "abc", lon: "135" }), null);
    assert.equal(placeFromQuery({ n: "x", lat: "35" }), null);
    assert.equal(placeFromQuery({ n: "x", lat: "35", lon: "1e3" }), null);
    assert.equal(placeFromQuery({ n: "x", lat: "999", lon: "135" }), null);
  });
});

describe("municipalityCandidates", () => {
  const found = [
    { title: "新潟県三条市", latitude: 37.63, longitude: 138.96 },
    { title: "新潟県三条市", latitude: 37.634, longitude: 138.964 },
    { title: "新潟県三条市本町", latitude: 37.63, longitude: 138.96 },
    { title: "京都府京都市中京区三条通", latitude: 38.31, longitude: 135.76 },
    { title: "新潟県燕市", latitude: 37.67, longitude: 138.88 },
  ];
  it("市町村の題だけを残し、同じ地点（小数2桁）は1つにまとめる", () => {
    const result = municipalityCandidates("三条", found);
    assert.deepEqual(result.map((item) => item.name), ["三条市"]);
    assert.equal(result[0].title, "新潟県三条市");
  });
  it("空の検索語・当たらない語は空", () => {
    assert.deepEqual(municipalityCandidates("  ", found), []);
    assert.deepEqual(municipalityCandidates("札幌", found), []);
  });
  it("件数の上限を守る", () => {
    const many = Array.from({ length: 10 }, (_, i) => ({ title: `県${i}三条市`.replace("県", "新潟県"), latitude: 30 + i, longitude: 130 }));
    assert.equal(municipalityCandidates("三条", many, 3).length, 3);
  });
  it("県名付きの検索語でも候補を残す（エリア選択は「県名＋市町村名」で引く。#1095）", () => {
    const result = municipalityCandidates("新潟県三条市", found);
    assert.deepEqual(result.map((item) => item.title), ["新潟県三条市"]);
    const fuchu = [
      { title: "東京都府中市", latitude: 35.67, longitude: 139.48 },
      { title: "広島県府中市", latitude: 34.57, longitude: 133.24 },
    ];
    // 県での絞り込みは呼び出し側（題が選んだ県で始まるか）。ここでは同名の別の県も候補に残す
    assert.deepEqual(municipalityCandidates("東京都府中市", fuchu).map((item) => item.title), ["東京都府中市", "広島県府中市"]);
    // 県名だけの検索語は従来どおり何も出さない（外して空になっても全件を通さない）
    assert.deepEqual(municipalityCandidates("東京都", fuchu), []);
    assert.deepEqual(municipalityCandidates("大阪府大阪市", [{ title: "大阪府大阪市", latitude: 34.69, longitude: 135.5 }]).map((item) => item.name), ["大阪市"]);
  });
});

describe("findRegisteredPlace（#868）", () => {
  const stored = [
    { id: "a", name: "多賀城市", latitude: 38.31, longitude: 140.99 },
    { id: "b", name: "三条市", latitude: 37.64, longitude: 138.96 },
  ];
  it("座標が一致すれば名前が違っても登録済み", () => {
    assert.equal(findRegisteredPlace({ name: "別名", latitude: 38.31, longitude: 140.99 }, stored)?.id, "a");
  });
  it("座標が少しずれても同名なら登録済み", () => {
    assert.equal(findRegisteredPlace({ name: "多賀城市", latitude: 38.33, longitude: 141.02 }, stored)?.id, "a");
  });
  it("同名でも遠ければ、名前が違って座標も違えば、登録済みにしない", () => {
    assert.equal(findRegisteredPlace({ name: "多賀城市", latitude: 36.5, longitude: 141.02 }, stored), null);
    assert.equal(findRegisteredPlace({ name: "塩竈市", latitude: 38.33, longitude: 141.02 }, stored), null);
  });
});

describe("withoutHomeDuplicates（#1504）", () => {
  const home = { name: "石巻市", latitude: 38.43, longitude: 141.30 };
  const stored = [
    { id: "a", name: "多賀城市", latitude: 38.31, longitude: 140.99 },
    { id: "b", name: "石巻市", latitude: 38.426, longitude: 141.297 },
    { id: "c", name: "別名", latitude: 38.43, longitude: 141.30 },
  ];
  it("自宅と同じ座標・同名で近い登録地点を除く", () => {
    assert.deepEqual(withoutHomeDuplicates(stored, home).map((p) => p.id), ["a"]);
  });
  it("自宅が無ければそのまま返す", () => {
    assert.equal(withoutHomeDuplicates(stored, null).length, 3);
  });
});

describe("現在地のURL（#882）", () => {
  it("hereHref は here=1 と丸めた座標を持ち、hereFromQuery で読み戻せる", () => {
    const href = hereHref({ latitude: 38.4312, longitude: 141.2949 }, "2026-11-15");
    assert.equal(href, "/weather?here=1&lat=38.43&lon=141.29&d=2026-11-15");
    const query = Object.fromEntries(new URL(href, "http://x").searchParams);
    assert.deepEqual(hereFromQuery(query), { name: "現在地", latitude: 38.43, longitude: 141.29 });
  });
  it("印が無い・座標が読めない・範囲外はnull", () => {
    assert.equal(hereFromQuery({ lat: "38.43", lon: "141.29" }), null);
    assert.equal(hereFromQuery({ here: "1", lat: "abc", lon: "135" }), null);
    assert.equal(hereFromQuery({ here: "1", lat: "95", lon: "135" }), null);
    assert.equal(hereFromQuery({ here: "0", lat: "34", lon: "135" }), null);
  });
});

describe("shouldAutoLocate（#882）", () => {
  it("素の /weather と日付だけのときは取りに行く", () => {
    assert.equal(shouldAutoLocate({}), true);
    assert.equal(shouldAutoLocate({ d: "2026-11-15" }), true);
  });
  it("検索・地点・現在地の指定があれば取りに行かない（座標が壊れていても）", () => {
    assert.equal(shouldAutoLocate({ q: "三条" }), false);
    assert.equal(shouldAutoLocate({ n: "多賀城市", lat: "35", lon: "135" }), false);
    assert.equal(shouldAutoLocate({ lat: "abc" }), false);
    assert.equal(shouldAutoLocate({ here: "1", lat: "34", lon: "135" }), false);
  });
});
