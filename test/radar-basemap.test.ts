import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import {
  type BasemapContext,
  DARK_PALETTE,
  LIGHT_PALETTE,
  MUNI_MIN_ZOOM,
  areaAt,
  basemapView,
  boxVisible,
  drawAreaHighlight,
  drawBasemap,
  findAreaRing,
  layoutLabels,
  parseBoundaries,
  weatherPointFor,
  worldPx,
} from "../src/lib/weather/radar-basemap.ts";

const data = parseBoundaries(JSON.parse(readFileSync("public/radar/japan-boundaries.json", "utf8")));

function fakeContext() {
  const calls: string[] = [];
  const strokes: { color: string; width: number }[] = [];
  const ctx: BasemapContext = {
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 0,
    lineJoin: "miter",
    fillRect: () => calls.push("fillRect"),
    beginPath: () => calls.push("beginPath"),
    moveTo: () => calls.push("moveTo"),
    lineTo: () => calls.push("lineTo"),
    closePath: () => calls.push("closePath"),
    fill: (rule) => calls.push(`fill:${rule}`),
    stroke: () => strokes.push({ color: String(ctx.strokeStyle), width: ctx.lineWidth }),
  };
  return { ctx, calls, strokes };
}

describe("境界データ（public/radar/japan-boundaries.json）", () => {
  it("同梱のJSONを読めて、海岸線・都道府県境・市町村境が分かれている", () => {
    assert.ok(data);
    assert.ok(data.coast.length > 0 && data.pref.length > 0 && data.muni.length > 0);
    // 湖（霞ヶ浦）は行政区域では陸の一部なので、別に持っている
    const kasumigaura = data.lakes.find((lake) => lake.minLon > 140.1 && lake.maxLon < 140.6 && lake.maxLat - lake.minLat > 0.2);
    assert.ok(kasumigaura, "霞ヶ浦がlakesにある");
    // どの面も参照しない弧は分類されない（元データに1本ある）
    assert.ok(data.coast.length + data.pref.length + data.muni.length >= data.arcs.length - 5);
    // 日本の範囲に収まる
    for (const arc of data.arcs) assert.ok(arc.minLon > 120 && arc.maxLon < 155 && arc.minLat > 20 && arc.maxLat < 47);
  });

  it("形が違うデータは読まずにnullを返す", () => {
    assert.equal(parseBoundaries(null), null);
    assert.equal(parseBoundaries({}), null);
    assert.equal(
      parseBoundaries({ transform: { scale: [1, 1], translate: [0, 0] }, arcs: [], rings: [[3]], coast: [], pref: [], muni: [], lakes: [] }),
      null,
    );
  });
});

describe("投影と間引き", () => {
  it("中心は枠の真ん中に来る", () => {
    const view = basemapView(35, 135, 10, 512, 384);
    const center = worldPx(35, 135, 10);
    assert.equal(Math.round(center.x - view.left), 256);
    assert.equal(Math.round(center.y - view.top), 192);
  });

  it("枠から遠い範囲・1px未満の範囲は描かない", () => {
    const view = basemapView(35, 135, 10, 512, 384);
    assert.equal(boxVisible({ minLon: 134.9, maxLon: 135.1, minLat: 34.9, maxLat: 35.1 }, view), true);
    assert.equal(boxVisible({ minLon: 139, maxLon: 140, minLat: 35, maxLat: 36 }, view), false);
    assert.equal(boxVisible({ minLon: 135, maxLon: 135.00001, minLat: 35, maxLat: 35.00001 }, view), false);
  });
});

describe("drawBasemap", () => {
  it("近い拡大では市町村境まで、遠いと都道府県境と海岸線だけを描く", () => {
    assert.ok(data);
    const near = fakeContext();
    drawBasemap(near.ctx, data, basemapView(36.0, 140.4, 10, 512, 384), LIGHT_PALETTE);
    // 市町村境→都道府県境→湖岸→海岸線（この範囲には霞ヶ浦が入る）
    assert.deepEqual(near.strokes.map((s) => s.color), [LIGHT_PALETTE.muni, LIGHT_PALETTE.pref, LIGHT_PALETTE.coast, LIGHT_PALETTE.coast]);
    assert.ok(near.calls.includes("fill:evenodd"));
    assert.ok(near.calls.filter((c) => c === "lineTo").length > 100);

    const far = fakeContext();
    drawBasemap(far.ctx, data, basemapView(36.0, 140.4, MUNI_MIN_ZOOM - 1, 512, 384), DARK_PALETTE);
    assert.ok(!far.strokes.some((s) => s.color === DARK_PALETTE.muni));
    assert.equal(far.strokes[0].color, DARK_PALETTE.pref);
  });
});

describe("選んだ地区の強調（#1073）", () => {
  it("点を含む市区町村の面を返す（県全体ではなく小さい面）", () => {
    assert.ok(data);
    const ring = findAreaRing(data, 38.3, 140.99); // 宮城県多賀城市あたり
    assert.ok(ring);
    assert.ok(ring.maxLon - ring.minLon < 0.4 && ring.maxLat - ring.minLat < 0.4);
    assert.ok(ring.minLon <= 140.99 && ring.maxLon >= 140.99 && ring.minLat <= 38.3 && ring.maxLat >= 38.3);
  });

  it("海の上ではnull", () => {
    assert.ok(data);
    assert.equal(findAreaRing(data, 30, 140), null);
  });

  it("強調は塗りと縁取りだけを描き、海の塗りつぶしをしない", () => {
    assert.ok(data);
    const ring = findAreaRing(data, 38.3, 140.99);
    assert.ok(ring);
    const { ctx, calls, strokes } = fakeContext();
    drawAreaHighlight(ctx, data, ring, basemapView(38.3, 140.99, 11, 400, 300), "rgba(1,2,3,0.3)", "#e0603e");
    assert.ok(!calls.includes("fillRect"));
    assert.ok(calls.includes("fill:undefined"));
    assert.deepEqual(strokes.map((s) => s.color), ["#e0603e"]);
  });
});

describe("タップした市町村（#1809）", () => {
  it("点から県名つきの市町村を引く。海の上はnull", () => {
    assert.ok(data);
    const tagajo = data.labels.find((item) => item.name === "多賀城市");
    assert.ok(tagajo);
    const label = areaAt(data, tagajo.latitude, tagajo.longitude);
    assert.deepEqual([label?.prefecture, label?.name], ["宮城県", "多賀城市"]);
    assert.equal(areaAt(data, 30, 140), null);
  });

  it("どの市町村も、天気を開く座標は丸めた後で面の内側にある", () => {
    assert.ok(data);
    const outside = data.labels.filter((label) => {
      const point = weatherPointFor(data, label, null);
      return areaAt(data, point.latitude, point.longitude) !== label;
    });
    assert.deepEqual(outside.map((label) => label.name), []);
  });

  it("代表地点が面の外なら使わず、内側なら使う", () => {
    assert.ok(data);
    const label = data.labels.find((item) => item.name === "多賀城市");
    assert.ok(label);
    // 代表点から約1kmの、面の内側の点
    const near = { latitude: label.latitude + 0.0101, longitude: label.longitude };
    assert.deepEqual(weatherPointFor(data, label, near), {
      latitude: Math.round(near.latitude * 100) / 100,
      longitude: Math.round(near.longitude * 100) / 100,
    });
    const outside = weatherPointFor(data, label, { latitude: 36.0, longitude: 139.0 });
    assert.equal(areaAt(data, outside.latitude, outside.longitude), label);
  });
});

describe("市区町村名（#1416）", () => {
  const measure = (name: string) => name.length * 13 + 6;
  const layout = (latitude: number, longitude: number, zoom: number, width = 393, height = 560, avoid: Parameters<typeof layoutLabels>[2]["avoid"] = []) => {
    assert.ok(data);
    return layoutLabels(data, basemapView(latitude, longitude, zoom, width, height), {
      measure,
      lineHeight: 19,
      selected: findAreaRing(data, latitude, longitude),
      avoid,
    });
  };

  it("政令市の区は市名つき、再編された浜松市の区は今の名前にする", () => {
    assert.ok(data);
    const names = new Set(data.labels.map((label) => label.name));
    for (const name of ["多賀城市", "仙台市泉区", "浜松市中央区", "浜松市浜名区", "浜松市天竜区", "浜松市"]) assert.ok(names.has(name), name);
    for (const name of ["浜松市中区", "浜松市北区", "浜松市浜北区"]) assert.ok(!names.has(name), name);
  });

  it("選んだ地区を最初に置き、周りの名前も重ならずに出す", () => {
    const labels = layout(38.2974, 140.9868, 11);
    assert.deepEqual([labels[0].name, labels[0].selected], ["多賀城市", true]);
    for (const name of ["塩竈市", "利府町", "七ヶ浜町"]) assert.ok(labels.some((label) => label.name === name), name);
    for (const a of labels) {
      for (const b of labels) {
        if (a !== b) assert.ok(Math.abs(a.x - b.x) >= (measure(a.name) + measure(b.name)) / 2 || Math.abs(a.y - b.y) >= 19);
      }
      assert.ok(a.x - measure(a.name) / 2 >= 0 && a.x + measure(a.name) / 2 <= 393 && a.y > 0 && a.y < 560);
    }
  });

  it("最大まで拡大して代表点が枠の外でも、見えている面に名前を置く", () => {
    // 代表点（多賀城市の中央付近）が外れるほど南へずらした枠
    assert.ok(data);
    const rep = data.labels.find((item) => item.name === "多賀城市");
    assert.ok(rep);
    const view = basemapView(38.255, 141.01, 12, 361, 271);
    assert.ok(worldPx(rep.latitude, rep.longitude, 12).y < view.top, "代表点は枠の上に外れている");
    const labels = layout(38.255, 141.01, 12, 361, 271);
    assert.ok(labels.some((label) => label.name === "多賀城市"));
  });

  it("避ける場所には置かず、遠い拡大では出さない", () => {
    assert.deepEqual(layout(38.2974, 140.9868, 11, 393, 560, [{ left: 0, top: 0, right: 393, bottom: 560 }]), []);
    assert.deepEqual(layout(38.2974, 140.9868, MUNI_MIN_ZOOM - 1), []);
  });
});
