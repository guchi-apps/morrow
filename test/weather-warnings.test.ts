import assert from "node:assert/strict";
import { test } from "node:test";

import { activeWarnings, findMunicipalArea, isFeedStale } from "../src/lib/weather/warning-core.ts";

// 形は2026-12-05の気象庁の実物（area.json・warning/data/r8/040000.json）から写した。氾濫の行は発表が無く、画面のコードから読んだ形。
const area = {
  class20s: {
    "0420200": { name: "石巻市", parent: "040010" },
    "0120601": { name: "釧路市釧路", parent: "014011" },
    "0120602": { name: "釧路市阿寒", parent: "014011" },
    "1410011": { name: "横浜市北部", parent: "140011" },
    "1410012": { name: "横浜市南部", parent: "140011" },
  },
  class15s: { "040010": { parent: "040000" }, "014011": { parent: "014020" }, "140011": { parent: "140010" } },
  class10s: { "040000": { parent: "040000" }, "014020": { parent: "014100" }, "140010": { parent: "140000" } },
};
const report = (reportDatetime: string, class20Items: unknown[]) => ({ reportDatetime, warning: { class10Items: [], class20Items } });
const item = (areaCode: string, ...kinds: { code?: string; status: string }[]) => ({ areaCode, kinds });
const ishinomaki = [{ code: "0420200", suffix: "" }];

test("市町村を区域と府県予報区へ当てる", () => {
  assert.deepEqual(findMunicipalArea(area, { code: "04202", name: "石巻市" }), { name: "石巻市", officeCode: "040000", areas: ishinomaki });
  // 先頭が0のコードと、市内が分かれる市町村
  assert.deepEqual(findMunicipalArea(area, { code: "01206", name: "釧路市" }), {
    name: "釧路市",
    officeCode: "014100",
    areas: [{ code: "0120601", suffix: "釧路" }, { code: "0120602", suffix: "阿寒" }],
  });
  // 政令指定都市の区は市の区域
  const ward = findMunicipalArea(area, { code: "14101", name: "横浜市鶴見区" });
  assert.equal(ward?.name, "横浜市");
  assert.deepEqual(ward?.areas.map((a) => a.suffix), ["北部", "南部"]);
  assert.equal(findMunicipalArea(area, { code: "99999", name: "どこか町" }), null);
  assert.equal(findMunicipalArea(null, { code: "04202", name: "石巻市" }), null);
});

test("発表中だけを重い順にまとめ、解除と対象外の区域は出さない", () => {
  const weather = [
    report("2026-12-05T19:46:00+09:00", [item("0420200", { code: "14", status: "発表" }), item("0410000", { code: "05", status: "発表" })]),
    report("2026-12-05T20:10:00+09:00", [item("0420200", { code: "43", status: "継続" }, { code: "15", status: "解除" })]),
  ];
  const result = activeWarnings(weather, [], ishinomaki);
  assert.deepEqual(result.warnings.map((w) => [w.name, w.level, w.partial]), [
    ["レベル4 大雨危険警報", 4, null],
    ["雷注意報", 2, null],
  ]);
  assert.equal(result.reportedAt, "2026-12-05T20:10:00+09:00");
  assert.equal(result.floodFailed, false);
});

test("市内の一部だけの発表には区域名を添える", () => {
  const areas = [{ code: "1410011", suffix: "北部" }, { code: "1410012", suffix: "南部" }];
  const weather = [
    report("2026-12-05T19:46:00+09:00", [
      item("1410011", { code: "03", status: "発表" }, { code: "14", status: "発表" }),
      item("1410012", { code: "14", status: "発表" }),
    ]),
  ];
  assert.deepEqual(activeWarnings(weather, [], areas).warnings.map((w) => [w.name, w.partial]), [
    ["レベル3 大雨警報", "北部"],
    ["雷注意報", null],
  ]);
});

test("発表なしと、形が違う・区域が無い回を混ぜない", () => {
  const none = [report("2026-12-05T19:46:00+09:00", [item("0420200", { status: "発表警報・注意報はなし" })])];
  assert.deepEqual(activeWarnings(none, [], ishinomaki), { warnings: [], reportedAt: null, floodFailed: false });
  assert.throws(() => activeWarnings({}, [], ishinomaki));
  assert.throws(() => activeWarnings([], [], ishinomaki));
  assert.throws(() => activeWarnings([report("2026-12-05T19:46:00+09:00", [])], [], ishinomaki));
});

test("氾濫の情報を足し、読めなければ気象の分を残して印を付ける", () => {
  const weather = [report("2026-12-05T19:46:00+09:00", [item("0420200", { code: "21", status: "発表" })])];
  const flood = [{ reportDatetime: "2026-12-05T21:00:00+09:00", item: { code: "40", status: "発表" }, class10Codes: ["040000"], class20Codes: ["0420200"] }];
  // 同じコードでも、気象（21＝乾燥）と氾濫（体系が別）は取り違えない
  assert.deepEqual(activeWarnings(weather, flood, ishinomaki).warnings.map((w) => w.name), ["レベル4 氾濫危険警報", "乾燥注意報"]);
  for (const broken of [null, {}, [{}]]) {
    const result = activeWarnings(weather, broken, ishinomaki);
    assert.equal(result.floodFailed, true);
    assert.deepEqual(result.warnings.map((w) => w.name), ["乾燥注意報"]);
  }
});

test("項目名の変更などで読めない回は「発表なし」にしない", () => {
  const at = "2026-12-05T19:46:00+09:00";
  assert.throws(() => activeWarnings([report(at, [{ areaCode: "0420200", warnings: [] }])], [], ishinomaki));
  assert.throws(() => activeWarnings([report(at, [{ areaCode: "0420200", kinds: [{ kindCode: "14", status: "発表" }] }])], [], ishinomaki));
});

test("表に無いコードは名称不明で出す", () => {
  const at = "2026-12-05T19:46:00+09:00";
  const weather = [report(at, [item("0420200", { code: "99", status: "発表" })])];
  const flood = [{ reportDatetime: at, item: { code: "98", status: "発表" }, class20Codes: ["0420200"] }];
  assert.deepEqual(activeWarnings(weather, flood, ishinomaki).warnings.map((w) => w.name), ["名称不明の警報・注意報（99）", "名称不明の氾濫情報（98）"]);
});

test("全国分のファイルが1日を超えて古い・時刻が読めないときは配信停止とみなす", () => {
  const now = Date.parse("2026-12-05T19:37:54Z");
  assert.equal(isFeedStale("Sat, 05 Dec 2026 19:35:10 GMT", now), false);
  assert.equal(isFeedStale("Thu, 28 May 2026 02:32:21 GMT", now), true);
  assert.equal(isFeedStale(null, now), true);
  assert.equal(isFeedStale("不明", now), true);
});
