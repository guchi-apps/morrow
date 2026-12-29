import assert from "node:assert/strict";
import { test } from "node:test";

import {
  PLACE_CATEGORIES,
  buildPlacesRequest,
  cleanKeyword,
  directionsUrl,
  parsePlaces,
  parsePlacesCardEvent,
  roundForSearch,
  todayHoursLabel,
} from "../src/lib/places/core.ts";
import { searchPlaces } from "../src/lib/places/fetch.ts";
import { PLACES_LIMIT, PLACES_LIMIT_WINDOW_MS, takePlacesSlot } from "../src/lib/places/limit.ts";

// 2026-12-19 は土曜
const NOW = new Date("2026-12-19T03:00:00Z");
const ORIGIN = { latitude: 35, longitude: 135 };
const SOBA = { category: "soba", keyword: null } as const;
// Places API (New) の応答の形（名前・位置は架空）
const place = (id: string, latitude: number, name: string) => ({
  id,
  displayName: { text: name, languageCode: "ja" },
  location: { latitude, longitude: 135 },
  primaryTypeDisplayName: { text: "そば店" },
  currentOpeningHours: { weekdayDescriptions: ["金曜日: 定休日", "土曜日: 11時00分～20時00分"] },
});
const RESPONSE = { places: [place("far", 35.01, "架空庵"), place("near", 35.001, "そば処 みほん"), place("out", 35.1, "遠い店")] };

test("カードの呼び出しを読み、知らない分類は飲食店にする", () => {
  assert.deepEqual(parsePlacesCardEvent("morrow_propose_action", { tool: "show_places_card", args: { category: "soba" } }), SOBA);
  assert.deepEqual(parsePlacesCardEvent("mcp_x_morrow_propose_action", '{"tool":"show_places_card","args":{"category":"??"}}'), {
    category: "restaurant",
    keyword: null,
  });
  assert.equal(parsePlacesCardEvent("morrow_propose_action", { tool: "show_timer_card" }), null);
  assert.equal(parsePlacesCardEvent("web_search", { tool: "show_places_card" }), null);
});

test("種類のある分類はNearby Search、店名・料理名と種類の無い分類はText Search。どちらも距離順", () => {
  const nearby = buildPlacesRequest({ category: "cafe", keyword: null }, ORIGIN);
  assert.equal(nearby.url, "https://places.googleapis.com/v1/places:searchNearby");
  assert.deepEqual(nearby.body.includedTypes, ["cafe", "coffee_shop"]);
  assert.deepEqual(nearby.body.locationRestriction, { circle: { center: ORIGIN, radius: 1000 } });
  assert.equal(nearby.body.maxResultCount, 20);
  assert.equal(nearby.body.rankPreference, "DISTANCE");

  const text = buildPlacesRequest({ category: "cafe", keyword: cleanKeyword('架空"珈琲') }, ORIGIN);
  assert.equal(text.url, "https://places.googleapis.com/v1/places:searchText");
  assert.equal(text.body.textQuery, "架空 珈琲");
  assert.equal(text.body.pageSize, 20);
  const { low, high } = (text.body.locationRestriction as { rectangle: { low: typeof ORIGIN; high: typeof ORIGIN } }).rectangle;
  assert.ok(low.latitude < 35 && high.latitude > 35 && low.longitude < 135 && high.longitude > 135);
  assert.equal(buildPlacesRequest(SOBA, ORIGIN).body.textQuery, PLACE_CATEGORIES.soba.text);
});

test("応答を読む。0件は places が無くてもよく、形が違えば失敗", () => {
  assert.equal(parsePlaces(RESPONSE, NOW)?.[0].hours, "今日 11時00分～20時00分");
  assert.deepEqual(parsePlaces({}, NOW), []);
  assert.equal(parsePlaces("<html>", NOW), null);
  assert.equal(parsePlaces({ places: {} }, NOW), null);
  assert.equal(parsePlaces({ places: [{ name: "形が違う" }] }, NOW), null);
});

test("営業時間は並び順によらず今日（日本時間）の分を選ぶ", () => {
  assert.equal(todayHoursLabel(["日曜日: 定休日", "土曜日: 24 時間営業"], NOW), "今日 24 時間営業");
  // UTCではまだ土曜でも、日本時間は日曜
  assert.equal(todayHoursLabel(["日曜日: 定休日"], new Date("2026-12-19T16:00:00Z")), "今日 定休日");
  assert.equal(todayHoursLabel(undefined, NOW), null);
});

test("鍵と取る項目を付けて呼び、半径の外を落として近い順に返し、結果は覚えない", async () => {
  let calls = 0;
  let status = 429;
  const fetcher = (async (_url: string, init: RequestInit) => {
    calls += 1;
    const headers = new Headers(init.headers);
    assert.equal(headers.get("x-goog-api-key"), "test-key");
    assert.equal(
      headers.get("x-goog-fieldmask"),
      "places.id,places.displayName,places.location,places.primaryTypeDisplayName,places.currentOpeningHours.weekdayDescriptions,places.attributions",
    );
    return new Response(JSON.stringify(RESPONSE), { status });
  }) as unknown as typeof fetch;
  assert.equal(await searchPlaces(SOBA, ORIGIN, "test-key", fetcher, NOW), null);
  assert.equal(calls, 1); // 課金の対象なので取り直さない
  status = 200;
  const found = await searchPlaces(SOBA, ORIGIN, "test-key", fetcher, NOW);
  assert.deepEqual(found?.map((shop) => shop.id), ["near", "far"]);
  await searchPlaces(SOBA, ORIGIN, "test-key", fetcher, NOW);
  assert.equal(calls, 3);
});

test("座標は3桁に丸め、地図で開くリンクはお店のidを指す", () => {
  assert.deepEqual(roundForSearch({ latitude: 35.123456, longitude: 140.98765 }), { latitude: 35.123, longitude: 140.988 });
  assert.equal(
    directionsUrl({ id: "abc", latitude: 35, longitude: 135 }),
    "https://www.google.com/maps/dir/?api=1&destination=35,135&destination_place_id=abc",
  );
});

test("検索は利用者ごとに10分あたりの回数で止め、時間がたてば戻る", () => {
  for (let i = 0; i < PLACES_LIMIT; i += 1) assert.equal(takePlacesSlot("a", i), true);
  assert.equal(takePlacesSlot("a", PLACES_LIMIT), false);
  assert.equal(takePlacesSlot("b", PLACES_LIMIT), true);
  assert.equal(takePlacesSlot("a", PLACES_LIMIT_WINDOW_MS), true);
});
