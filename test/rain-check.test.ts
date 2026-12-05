/**
 * 天気・地名の純粋な読み替え（`rain-check.ts`）。住所検索・市町村コード表・Open-Meteoの応答を読む。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  municipalityFromReverse,
  nextHours,
  parseGsiSearch,
  parseMuniTable,
  parseOpenMeteo,
  windArrowRotation,
  windDirectionName,
  hourlyPoint,
  hoursFrom,
} from "../src/lib/weather/rain-check.ts";

describe("住所検索の応答", () => {
  it("形の違う候補は落とす", () => {
    assert.deepEqual(parseGsiSearch([{ properties: { title: "x" } }, { geometry: { coordinates: ["a", 1] }, properties: { title: "y" } }]), []);
    assert.deepEqual(parseGsiSearch({ error: true }), []);
  });
});

describe("市町村コード表", () => {
  const table = parseMuniTable(`
GSI.MUNI_ARRAY["27207"] = '27,大阪府,27207,高槻市';
GSI.MUNI_ARRAY["27127"] = '27,大阪府,27127,大阪市　北区';
GSI.MUNI_ARRAY["1101"] = '1,北海道,1101,札幌市　中央区';
`);

  it("逆ジオコーダのコードから名前を引く（先頭の0・区の全角空白を揃える）", () => {
    assert.equal(municipalityFromReverse({ results: { muniCd: "27207", lv01Nm: "高槻町" } }, table), "高槻市");
    assert.equal(municipalityFromReverse({ results: { muniCd: "27127" } }, table), "大阪市北区");
    assert.equal(municipalityFromReverse({ results: { muniCd: "01101" } }, table), "札幌市中央区");
  });

  it("海上など当たらない応答はnull", () => {
    assert.equal(municipalityFromReverse({}, table), null);
    assert.equal(municipalityFromReverse({ results: { muniCd: "99999" } }, table), null);
  });
});

describe("予報のまとめ", () => {
  const hours = Array.from({ length: 24 }, (_, hour) => hour);
  const forecast = parseOpenMeteo({
    hourly: {
      time: hours.map((hour) => `2026-10-20T${String(hour).padStart(2, "0")}:00`),
      weather_code: hours.map((hour) => (hour >= 10 && hour < 15 ? 63 : 3)),
      temperature_2m: hours.map((hour) => 15 + hour / 2),
      precipitation_probability: hours.map((hour) => (hour >= 10 && hour < 15 ? 80 : 20)),
    },
    daily: {
      time: ["2026-10-20"],
      weather_code: [63],
      temperature_2m_max: [26.5],
      temperature_2m_min: [15],
      precipitation_probability_max: [80],
    },
  });

  it("時間の無い応答は失敗（null）", () => {
    assert.equal(parseOpenMeteo({ hourly: {} }), null);
    assert.ok(forecast);
  });

  it("この先3時間で雨になる最初の時刻", () => {
    assert.ok(forecast);
    assert.deepEqual(nextHours(forecast, "2026-10-20T08:00"), { pop: 80, rainFrom: "10:00" });
    assert.deepEqual(nextHours(forecast, "2026-10-20T16:00"), { pop: 20, rainFrom: null });
    assert.deepEqual(nextHours(forecast, "2026-10-21T00:00"), { pop: null, rainFrom: null });
  });

});

describe("1時間ごと（#594）", () => {
  it("開いた時刻によらず、いまから24時間ぶんを切り出す（#599）", () => {
    const rows = [
      ...Array.from({ length: 24 }, (_, hour) => ({ date: "2026-10-20", hour })),
      ...Array.from({ length: 24 }, (_, hour) => ({ date: "2026-10-21", hour })),
    ];
    const label = (row: { date: string; hour: number }) => `${row.date.slice(8)}:${row.hour}`;
    const morning = hoursFrom(rows, "2026-10-20", 7);
    assert.equal(morning.length, 24);
    assert.deepEqual([label(morning[0]), label(morning.at(-1)!)], ["20:7", "21:6"]);
    // 23時台に開いても翌4時で切れず、翌22時まで出る（#599の再現）
    const night = hoursFrom(rows, "2026-10-20", 23);
    assert.equal(night.length, 24);
    assert.deepEqual([label(night[0]), label(night[1]), label(night.at(-1)!)], ["20:23", "21:0", "21:22"]);
    assert.equal(hoursFrom(rows, "2026-10-20", 0).length, 24);
    // 材料が尽きる端（キャッシュが日付をまたいだ直後など）は、ある分だけ
    assert.deepEqual(hoursFrom(rows, "2026-10-21", 20).map(label), ["21:20", "21:21", "21:22", "21:23"]);
    assert.deepEqual(hoursFrom(rows, "2026-10-22", 0), []);
  });

  it("時間別の降水量（mm）を読む。無い時間はnull（#609）", () => {
    const parsed = parseOpenMeteo({
      hourly: { time: ["2026-10-20T00:00", "2026-10-20T01:00"], precipitation: [0.4] },
    });
    assert.deepEqual(parsed?.hourly.map((point) => point.precipitation), [0.4, null]);
  });

  it("予報からある時の点を引く", () => {
    const forecast = parseOpenMeteo({
      hourly: { time: ["2026-10-20T09:00"], weather_code: [61], temperature_2m: [18], precipitation_probability: [60] },
    });
    assert.ok(forecast);
    assert.equal(hourlyPoint(forecast, "2026-10-20", 9)?.pop, 60);
    assert.equal(hourlyPoint(forecast, "2026-10-20", 10), null);
  });
});

describe("風（#1239）", () => {
  it("風速・風向を読み、無ければnull", () => {
    const forecast = parseOpenMeteo({
      hourly: { time: ["2026-10-20T00:00", "2026-10-20T01:00"], wind_speed_10m: [3.4], wind_direction_10m: [315] },
    });
    assert.deepEqual(
      forecast?.hourly.map(({ windSpeed, windDirection }) => ({ windSpeed, windDirection })),
      [
        { windSpeed: 3.4, windDirection: 315 },
        { windSpeed: null, windDirection: null },
      ],
    );
  });

  it("吹いてくる方角を8方位の名前にする", () => {
    assert.deepEqual([0, 22, 23, 90, 180, 315, 338, 360].map(windDirectionName), ["北", "北", "北東", "東", "南", "北西", "北", "北"]);
  });

  it("矢印は吹いていく向きへ回す", () => {
    assert.deepEqual([0, 90, 180, 270, 360].map(windArrowRotation), [180, 270, 0, 90, 180]);
  });
});
