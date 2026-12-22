import assert from "node:assert/strict";
import { test } from "node:test";

import {
  buildOverpassQuery,
  cleanKeyword,
  fitMap,
  nearest,
  openingHoursLabel,
  parseOverpass,
  parsePlacesCardEvent,
  roundForSearch,
} from "../src/lib/places/core.ts";
import { OVERPASS_USER_AGENT, searchPlaces } from "../src/lib/places/fetch.ts";

// 応答の実例の形（名前・位置は架空）
const RESPONSE = {
  elements: [
    { type: "node", id: 1, lat: 35.001, lon: 135.001, tags: { amenity: "restaurant", cuisine: "soba", name: "架空庵", opening_hours: "Mo-Fr 11:00-20:00; Su off" } },
    { type: "way", id: 2, center: { lat: 35.0001, lon: 135.0001 }, tags: { amenity: "restaurant", name: "そば処 みほん" } },
    { type: "node", id: 3, lat: 35.0, lon: 135.0, tags: { amenity: "restaurant", cuisine: "ramen", name: "中華そば 例" } },
    { type: "node", id: 4, lat: 35.0, lon: 135.0, tags: { amenity: "restaurant" } },
  ],
};
const SOBA = { category: "soba", keyword: null } as const;

test("カードの呼び出しを読み、知らない分類は飲食店にする", () => {
  assert.deepEqual(parsePlacesCardEvent("morrow_propose_action", { tool: "show_places_card", args: { category: "soba" } }), SOBA);
  assert.deepEqual(parsePlacesCardEvent("mcp_x_morrow_propose_action", '{"tool":"show_places_card","args":{"category":"??"}}'), {
    category: "restaurant",
    keyword: null,
  });
  assert.equal(parsePlacesCardEvent("morrow_propose_action", { tool: "show_timer_card" }), null);
  assert.equal(parsePlacesCardEvent("web_search", { tool: "show_places_card" }), null);
});

test("探す言葉はOverpass QLを壊せない", () => {
  assert.equal(cleanKeyword('とんかつ"];node(1);'), "とんかつ ;node 1 ;");
  assert.equal(cleanKeyword("\\ .*"), null);
  const query = buildOverpassQuery({ category: "restaurant", keyword: cleanKeyword('a"b') }, { latitude: 35, longitude: 135 });
  assert.match(query, /\["name"~"a b",i\]/);
  // 件数で切ると、距離順でない出力から近い店が落ちる
  assert.match(query, /out center tags;$/);
});

test("応答を読み、名前の無い店と中華そばは出さない。形が違う・実行時エラーは失敗", () => {
  const places = parseOverpass(RESPONSE, SOBA);
  assert.deepEqual(places?.map((place) => place.name), ["架空庵", "そば処 みほん"]);
  assert.equal(places?.[0].hours, "月〜金 11:00〜20:00; 日 休み");
  assert.equal(parseOverpass({ elements: [], remark: "runtime error: Query timed out" }, SOBA), null);
  assert.equal(parseOverpass("<html>", SOBA), null);
  assert.deepEqual(parseOverpass({ elements: [] }, SOBA), []);
});

test("近い順に並べ、座標は3桁に丸め、地図は全部の点が入る", () => {
  const origin = { latitude: 35, longitude: 135 };
  const sorted = nearest(parseOverpass(RESPONSE, SOBA) ?? [], origin, 5);
  assert.equal(sorted[0].name, "そば処 みほん");
  assert.deepEqual(roundForSearch({ latitude: 35.123456, longitude: 140.98765 }), { latitude: 35.123, longitude: 140.988 });
  // 約1.4kmの差でも拡大率が下がる
  assert.ok(fitMap([origin, { latitude: 35.01, longitude: 135.01 }], 320, 200).zoom < fitMap([origin, origin], 320, 200).zoom);
  assert.equal(openingHoursLabel("24/7"), "24時間営業");
});

test("アプリ名のUser-Agentを付けて呼び、成功だけを覚える", async () => {
  let calls = 0;
  let status = 502;
  const fetcher = (async (_url: string, init: RequestInit) => {
    calls += 1;
    assert.equal(new Headers(init.headers).get("user-agent"), OVERPASS_USER_AGENT);
    return new Response(JSON.stringify(RESPONSE), { status });
  }) as unknown as typeof fetch;
  const origin = { latitude: 35, longitude: 135 };
  assert.equal(await searchPlaces(SOBA, origin, fetcher, 0), null);
  status = 200;
  assert.equal((await searchPlaces(SOBA, origin, fetcher, 0))?.length, 2);
  await searchPlaces(SOBA, origin, fetcher, 0);
  assert.equal(calls, 4); // 混雑の502は2回まで取り直す（3回）＋成功の1回。覚えた後は呼ばない
});
