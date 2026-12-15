import assert from "node:assert/strict";
import test from "node:test";

import { apnsExpiration } from "../src/lib/push/apns-core.ts";
import {
  alertText,
  distanceKm,
  estimateInstrumentalIntensity,
  intensityFromInstrumental,
  isFresh,
  jstTime,
  observedPoints,
  parseEew,
  predictedPoints,
  shouldRenotify,
  type AlertPoint,
} from "../src/lib/quake/core.ts";
import type { Quake } from "../src/lib/weather/quake-core.ts";

/** Wolfx `jma_eew.json` の実物（2026-12-15取得）から地名・数値だけ架空の値に直したもの */
const EEW = {
  Title: "緊急地震速報（予報）",
  EventID: "20261215112024",
  Serial: 4,
  AnnouncedTime: "2026/12/15 11:21:18",
  OriginTime: "2026/12/15 11:19:59",
  Hypocenter: "架空の沖",
  Latitude: 35.0,
  Longitude: 140.0,
  Magnitude: 5.8,
  Magunitude: 5.8,
  Depth: 40,
  MaxIntensity: "3",
  isSea: true,
  isTraining: false,
  isAssumption: false,
  isWarn: false,
  isFinal: false,
  isCancel: false,
};

const point = (label: string, latitude: number, longitude: number, municipalityCode: string | null = null): AlertPoint => ({ label, latitude, longitude, municipalityCode });

test("速報を読む: 日本時間の時刻・震度（弱・強の表記も）・使えない速報", () => {
  const eew = parseEew(EEW);
  assert.equal(eew.eventId, "20261215112024");
  assert.equal(eew.originAt, Date.parse("2026-12-15T11:19:59+09:00"));
  assert.equal(eew.maxIntensity, "3");
  assert.equal(eew.usable, true);
  assert.equal(parseEew({ ...EEW, MaxIntensity: "5弱" }).maxIntensity, "5-");
  assert.equal(parseEew({ ...EEW, MaxIntensity: "不明" }).maxIntensity, null);
  assert.equal(parseEew({ ...EEW, isTraining: true }).usable, false);
  assert.equal(parseEew({ ...EEW, isCancel: true }).usable, false);
  assert.equal(parseEew({ ...EEW, isAssumption: true }).usable, false);
});

test("形が違う速報は投げる（速報なしと混ぜない）", () => {
  assert.throws(() => parseEew(null));
  assert.throws(() => parseEew({ ...EEW, EventID: "x" }));
  assert.throws(() => parseEew({ ...EEW, Latitude: "北" }));
  assert.throws(() => parseEew({ ...EEW, OriginTime: "昨日" }));
  assert.ok(Number.isNaN(jstTime("2026-12-15")));
});

test("距離: 東京〜大阪は約400km", () => {
  const km = distanceKm(35.68, 139.76, 34.69, 135.5);
  assert.ok(km > 390 && km < 410, String(km));
});

test("推定震度は震源に近いほど大きく、遠いほど小さい。最大予測震度を超えない", () => {
  const eew = parseEew(EEW);
  const open = { ...eew, maxIntensity: null };
  const near = estimateInstrumentalIntensity(open, 35.0, 140.0);
  const mid = estimateInstrumentalIntensity(open, 35.0, 141.5);
  const far = estimateInstrumentalIntensity(open, 35.0, 148.0);
  assert.ok(near > mid && mid > far, `${near} ${mid} ${far}`);
  assert.ok(near > 3.5, "上限が無ければ震源の真上は震度3を超える");
  assert.ok(estimateInstrumentalIntensity(eew, 35.0, 140.0) <= 3.5, "最大予測震度3の上端（3.5）で止まる");
  assert.ok(far < 0.5, `遠い地点は震度1に届かない: ${far}`);
});

test("震度階級への換算: 0.5未満は震度1に届かない", () => {
  assert.equal(intensityFromInstrumental(0.49), null);
  assert.equal(intensityFromInstrumental(0.5), "1");
  assert.equal(intensityFromInstrumental(1.5), "2");
  assert.equal(intensityFromInstrumental(4.5), "5-");
  assert.equal(intensityFromInstrumental(5.5), "6-");
  assert.equal(intensityFromInstrumental(Number.NaN), null);
});

test("予測の対象: 震度1以上と推定される地点だけ・強い順。使えない速報と深い地震は出さない", () => {
  const eew = parseEew(EEW);
  const hits = predictedPoints(eew, [point("遠方", 35.0, 148.0), point("近く", 35.0, 140.1), point("やや近く", 35.0, 140.4)]);
  assert.deepEqual(hits.map((hit) => hit.point.label), ["近く", "やや近く"]);
  assert.equal(predictedPoints(parseEew({ ...EEW, isTraining: true }), [point("近く", 35.0, 140.1)]).length, 0);
  assert.equal(predictedPoints(parseEew({ ...EEW, Depth: 300 }), [point("近く", 35.0, 140.1)]).length, 0);
});

test("実測の対象: 市町村コードで引く。震度速報だけ（市町村別が無い）ならnull", () => {
  const quake: Quake = {
    eid: "20261215112024",
    occurredAt: Date.parse("2026-12-15T11:20:00+09:00"),
    epicenter: "架空の沖",
    magnitude: "5.8",
    depthKm: 40,
    maxIntensity: "3",
    detailed: true,
    prefectures: [],
    cities: [
      { code: "1234500", intensity: "1" },
      { code: "1234501", intensity: "2" },
      { code: "9999900", intensity: "3" },
    ],
  };
  const points = [point("自宅", 0, 0, "12345"), point("別の所", 0, 0, "55555"), point("引けない所", 0, 0, null)];
  const hits = observedPoints(quake, points);
  assert.deepEqual(hits?.map((hit) => [hit.point.label, hit.intensity]), [["自宅", "2"]]);
  assert.equal(observedPoints({ ...quake, detailed: false, cities: [] }, points), null);
});

test("送り直しは震度4以上へ上がった回だけ", () => {
  assert.equal(shouldRenotify("2", "4"), true);
  assert.equal(shouldRenotify("2", "3"), false);
  assert.equal(shouldRenotify("4", "5-"), false);
});

test("古い速報・先の時刻は新着として扱わない", () => {
  const now = Date.parse("2026-12-15T12:00:00+09:00");
  assert.equal(isFresh(now - 5 * 60_000, now), true);
  assert.equal(isFresh(now - 11 * 60_000, now), false);
  assert.equal(isFresh(now + 5 * 60_000, now), false);
});

test("文面: 予測は推定であることを書き、実測は気象庁の発表と書く", () => {
  const hits = [{ point: point("自宅", 0, 0), intensity: "2" as const }, { point: point("実家", 0, 0), intensity: "1" as const }];
  const predicted = alertText("predicted", hits, "架空の沖", "5.8", "3");
  assert.match(predicted.title, /自宅・実家で震度2くらいの揺れの予測/);
  assert.match(predicted.body, /推定/);
  const observed = alertText("observed", hits, "架空の沖", "5.8", "3");
  assert.match(observed.title, /自宅・実家で震度2を観測/);
  assert.match(observed.body, /気象庁の発表.*最大震度3/);
});

test("APNsの有効期限: 指定した通知だけ付ける", () => {
  assert.equal(apnsExpiration(600, 1_000), "1600");
  assert.equal(apnsExpiration(undefined, 1_000), null);
  assert.equal(apnsExpiration(0, 1_000), null);
});
