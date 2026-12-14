import assert from "node:assert/strict";
import { test } from "node:test";

import { kmoniFrameUrls, kmoniTimeLabel, parseKmoniLatest, shiftKmoniTime } from "../src/lib/weather/kmoni-core.ts";
import {
  activeTsunami,
  depthKmOf,
  intensityLabel,
  latestTsunamiReport,
  localQuakes,
  majorQuakes,
  parseQuakeList,
} from "../src/lib/weather/quake-core.ts";

// 形は2026-12-14の気象庁の実物（bosai/quake/data/list.json）から写した（市町村の並びは一部だけ）。
// 同じ地震（eid）の報が、震度速報（市町村なし）→ 震源に関する情報（震度なし）→ 震源・震度情報 の順に別の行で並ぶ。
const preliminary = {
  ctt: "20261214015529", eid: "20261214015359", rdt: "2026-12-14T01:55:00+09:00", ttl: "震度速報", ift: "発表",
  at: "2026-12-14T01:53:00+09:00", anm: "", cod: "", mag: "", maxi: "3",
  int: [{ code: "03", maxi: "3", city: [] }], json: "20261214015529_20261214015359_VXSE51_0.json",
};
const hypocenter = {
  ctt: "20261214015617", eid: "20261214015359", rdt: "2026-12-14T01:56:00+09:00", ttl: "震源に関する情報", ift: "発表",
  at: "2026-12-14T01:53:00+09:00", anm: "岩手県沖", cod: "+39.3+142.1-50000/", mag: "4.4", maxi: "",
  int: [], json: "20261214015617_20261214015359_VXSE52_0.json",
};
const detailed = {
  ctt: "20261214015706", eid: "20261214015359", rdt: "2026-12-14T01:57:00+09:00", ttl: "震源・震度情報", ift: "発表",
  at: "2026-12-14T01:53:00+09:00", anm: "岩手県沖", cod: "+39.3+142.1-50000/", mag: "4.4", maxi: "3",
  int: [
    { code: "03", maxi: "3", city: [{ code: "0321100", maxi: "3" }, { code: "0320100", maxi: "1" }] },
    { code: "04", maxi: "2", city: [{ code: "0420500", maxi: "2" }] },
  ],
  json: "20261214015706_20261214015359_VXSE5k_1.json",
};
// 政令指定都市の区（札幌市北区 0110200）と、ごく浅い震源（深さ+0）
const sapporo = {
  ctt: "20261214190125", eid: "20261214185835", rdt: "2026-12-14T19:01:00+09:00", ttl: "震源・震度情報", ift: "発表",
  at: "2026-12-14T18:58:00+09:00", anm: "石狩地方中部", cod: "+43.1+141.3+0/", mag: "2.8", maxi: "1",
  int: [{ code: "01", maxi: "1", city: [{ code: "0110200", maxi: "1" }] }], json: "x.json",
};
const major = {
  ctt: "20261214050000", eid: "20261214043100", rdt: "2026-12-14T04:35:00+09:00", ttl: "震源・震度情報", ift: "発表",
  at: "2026-12-14T04:31:00+09:00", anm: "福島県沖", cod: "+37.5+141.5-50000/", mag: "6.1", maxi: "5-",
  int: [{ code: "07", maxi: "5-", city: [{ code: "0720100", maxi: "5-" }] }], json: "y.json",
};
// 震度を持たない種類（遠地地震・解説情報）は地震としてまとめない
const distant = {
  ctt: "20261130125435", eid: "20261130121430", rdt: "2026-11-30T12:54:00+09:00", ttl: "遠地地震に関する情報", ift: "発表",
  at: "2026-11-30T12:08:00+09:00", anm: "アリューシャン列島", cod: "+51.6+177.0/", mag: "7.5", maxi: "", int: [], json: "z.json",
};

const NOW = Date.parse("2026-12-14T20:00:00+09:00");

test("同じ地震の報をまとめ、震源・震度はそれぞれ値のある最新の報を使う", () => {
  const [quake] = parseQuakeList([detailed, hypocenter, preliminary]);
  assert.equal(quake.eid, "20261214015359");
  assert.equal(quake.epicenter, "岩手県沖");
  assert.equal(quake.magnitude, "4.4");
  assert.equal(quake.depthKm, 50);
  assert.equal(quake.maxIntensity, "3");
  assert.equal(quake.detailed, true);
  assert.equal(quake.cities.length, 3);
  assert.equal(parseQuakeList([distant]).length, 0);
});

test("地点の市町村の震度で絞る（市町村コードの前方5桁）", () => {
  const quakes = parseQuakeList([detailed, hypocenter, preliminary, sapporo]);
  assert.deepEqual(
    localQuakes(quakes, "03211", NOW).map((item) => [item.quake.eid, item.intensity, item.preliminary]),
    [["20261214015359", "3", false]],
  );
  // 揺れた県でも、市町村ごとの震度に入っていない市町村は「揺れなし」
  assert.deepEqual(localQuakes(quakes, "03202", NOW), []);
  // 政令指定都市の区
  assert.equal(localQuakes(quakes, "01102", NOW)[0].intensity, "1");
  assert.equal(localQuakes(quakes, "01101", NOW).length, 0);
});

test("震度速報しか無い段階は、地点の都道府県の最大震度を速報として載せる", () => {
  const quakes = parseQuakeList([preliminary]);
  const [item] = localQuakes(quakes, "03202", Date.parse("2026-12-14T01:56:00+09:00"));
  assert.equal(item.intensity, "3");
  assert.equal(item.preliminary, true);
  assert.equal(item.quake.epicenter, null);
  // ほかの県は出さない
  assert.deepEqual(localQuakes(quakes, "04205", NOW), []);
});

test("震度を持たない後続の報で、震度を消さない（計画レビューの2例）", () => {
  // 震度速報 → 震源に関する情報（int: []）の間（震源・震度情報の前）も、震度速報の震度を使い続ける
  const [early] = localQuakes(parseQuakeList([hypocenter, preliminary]), "03202", Date.parse("2026-12-14T01:56:30+09:00"));
  assert.equal(early.intensity, "3");
  assert.equal(early.preliminary, true);
  assert.equal(early.quake.epicenter, "岩手県沖");

  // 震源・震度情報 → 顕著な地震の震源要素更新のお知らせ（int: []・maxi 空）でも、地点の欄と全国の5弱以上から消さない
  const update = {
    ...major, ctt: "20261214042500", rdt: "2026-12-14T06:25:00+09:00", ttl: "顕著な地震の震源要素更新のお知らせ", maxi: "", int: [], json: "w.json",
  };
  const quakes = parseQuakeList([update, major]);
  assert.equal(localQuakes(quakes, "07201", NOW)[0].intensity, "5-");
  assert.deepEqual(majorQuakes(quakes, NOW).map((quake) => quake.maxIntensity), ["5-"]);
});

test("24時間より前・先の地震は出さない。6件以上でも全件を返す（古い本震を落とさない）", () => {
  const quakes = parseQuakeList([detailed]);
  assert.equal(localQuakes(quakes, "03211", Date.parse("2026-12-15T01:54:00+09:00")).length, 0);
  const many = Array.from({ length: 7 }, (_, i) => ({ ...detailed, eid: `e${i}`, at: `2026-12-14T1${i}:00:00+09:00` }));
  const local = localQuakes(parseQuakeList(many), "03211", NOW);
  assert.equal(local.length, 7);
  assert.equal(local[0].quake.eid, "e6");
  assert.equal(local[6].quake.eid, "e0");
});

test("全国の大きな地震は最大震度5弱以上・24時間", () => {
  const quakes = parseQuakeList([detailed, major, sapporo]);
  assert.deepEqual(majorQuakes(quakes, NOW).map((quake) => quake.eid), ["20261214043100"]);
  assert.deepEqual(majorQuakes(quakes, NOW + 24 * 60 * 60 * 1000), []);
});

test("形が変わった一覧は「揺れなし」にせず投げる", () => {
  assert.throws(() => parseQuakeList({ items: [] }));
  assert.throws(() => parseQuakeList([{ id: 1 }, { id: 2 }]));
  assert.deepEqual(parseQuakeList([]), []);
});

test("深さと震度の表記", () => {
  assert.equal(depthKmOf("+39.3+142.1-50000/"), 50);
  assert.equal(depthKmOf("+43.1+141.3+0/"), 0);
  assert.equal(depthKmOf("+51.6+177.0/"), null);
  assert.equal(depthKmOf(""), null);
  assert.equal(intensityLabel("5-"), "5弱");
  assert.equal(intensityLabel("6+"), "6強");
});

// 2026-12-14の実物（tsunami/data/list.json の1件と、その詳細 VTSE41）。2週間前に有効期限が切れた津波予報が「発表」のまま残っていた
const tsunamiList = [
  {
    ctt: "20261130130030", eid: "20261130121430", rdt: "2026-11-30T13:00:00+09:00", ttl: "津波予報", ift: "発表",
    at: "2026-11-30T12:08:00+09:00", anm: "アリューシャン列島", json: "20261130130030_20261130121430_VTSE41_0.json",
  },
  { ctt: "20261130120000", eid: "20261130121430", rdt: "2026-11-30T12:30:00+09:00", ttl: "津波情報", ift: "発表", json: "20261130123000_20261130121430_VTSE51_0.json" },
];
const tsunamiDetail = (validDateTime: string, items: { area: string; kind: string }[], infoType = "発表") => ({
  Head: { Title: "津波予報", ReportDateTime: "2026-11-30T13:00:00+09:00", ValidDateTime: validDateTime, InfoType: infoType },
  Body: {
    Tsunami: {
      Forecast: {
        Item: items.map(({ area, kind }) => ({ Area: { Name: area, Code: "100" }, Category: { Kind: { Name: kind, Code: "71" }, LastKind: { Name: "津波なし", Code: "00" } } })),
      },
    },
  },
});

test("津波は警報・注意報・予報の最新の報を選ぶ", () => {
  assert.equal(latestTsunamiReport(tsunamiList), "20261130130030_20261130121430_VTSE41_0.json");
  assert.equal(latestTsunamiReport([]), null);
  assert.throws(() => latestTsunamiReport({}));
});

test("有効期限を過ぎた・取消・解除だけの津波は発表中にしない", () => {
  const items = [{ area: "北海道太平洋沿岸東部", kind: "津波予報（若干の海面変動）" }];
  assert.equal(activeTsunami(tsunamiDetail("2026-12-01T15:00:00+09:00", items), NOW), null);
  assert.equal(activeTsunami(tsunamiDetail("2026-12-15T15:00:00+09:00", items, "取消"), NOW), null);
  assert.equal(activeTsunami(tsunamiDetail("2026-12-15T15:00:00+09:00", [{ area: "A", kind: "津波注意報解除" }, { area: "B", kind: "津波なし" }]), NOW), null);
  assert.throws(() => activeTsunami({ Body: {} }, NOW));
});

test("発表中の津波は、いちばん重い区分と区域の数を返す", () => {
  const result = activeTsunami(
    tsunamiDetail("2026-12-15T15:00:00+09:00", [
      { area: "北海道太平洋沿岸東部", kind: "津波注意報" },
      { area: "青森県太平洋沿岸", kind: "津波警報" },
      { area: "岩手県", kind: "津波予報（若干の海面変動）" },
    ]),
    NOW,
  );
  assert.deepEqual(result, { label: "津波警報", level: 3, areas: ["青森県太平洋沿岸"], areaCount: 3, reportedAt: "2026-11-30T13:00:00+09:00" });
  assert.equal(activeTsunami(tsunamiDetail("2026-12-15T15:00:00+09:00", [{ area: "A", kind: "大津波警報" }]), NOW)?.label, "大津波警報");
});

// 強震モニタ（2026-12-14に http://www.kmoni.bosai.go.jp で確認した形）
test("強震モニタの時刻とURL", () => {
  assert.equal(parseKmoniLatest({ latest_time: "2026/12/14 23:03:37", result: { status: "success" } }), "20261214230337");
  assert.equal(parseKmoniLatest({ latest_time: "" }), null);
  assert.equal(parseKmoniLatest(null), null);
  assert.equal(shiftKmoniTime("20261231235959", 1), "20270101000000");
  assert.equal(shiftKmoniTime("20261201000000", -1), "20261130235959");
  assert.throws(() => shiftKmoniTime("../x", 1));
  assert.deepEqual(kmoniFrameUrls("20261214230639"), {
    realtime: "http://www.kmoni.bosai.go.jp/data/map_img/RealTimeImg/jma_s/20261214/20261214230639.jma_s.gif",
    psWave: "http://www.kmoni.bosai.go.jp/data/map_img/PSWaveImg/eew/20261214/20261214230639.eew.gif",
  });
  assert.equal(kmoniTimeLabel("20261214230639"), "23:06:39");
});
