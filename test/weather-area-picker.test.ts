import assert from "node:assert/strict";
import { test } from "node:test";

import {
  AREAS,
  areaById,
  isRegisteredMunicipality,
  municipalitiesOf,
  parseMuniEntries,
  prefecturesOf,
  registeredByPref,
  registeredInArea,
} from "@/lib/weather/area-picker";

const SAMPLE = `
GSI.MUNI_ARRAY["27100"] = '27,大阪府,27100,大阪市';
GSI.MUNI_ARRAY["27102"] = '27,大阪府,27102,大阪市　北区';
GSI.MUNI_ARRAY["27202"] = '27,大阪府,27202,堺市';
GSI.MUNI_ARRAY["29201"] = '29,奈良県,29201,奈良市';
`;

test("政令市の区は市に畳み、同じ都道府県の同名は1件にする", () => {
  const entries = parseMuniEntries(SAMPLE);
  assert.deepEqual(municipalitiesOf(27, entries).map((e) => e.name), ["大阪市", "堺市"]);
  assert.equal(entries.length, 3);
});

test("エリアは都道府県コード1〜47をちょうど1回ずつ含む", () => {
  const codes = AREAS.flatMap((a) => [...a.prefectures]).sort((a, b) => a - b);
  assert.deepEqual(codes, Array.from({ length: 47 }, (_, i) => i + 1));
});

test("エリアの都道府県は一覧にあるものだけをコード順で返す", () => {
  const kinki = areaById("kinki")!;
  assert.deepEqual(prefecturesOf(kinki, parseMuniEntries(SAMPLE)), [
    { code: 27, name: "大阪府" },
    { code: 29, name: "奈良県" },
  ]);
  assert.equal(areaById("x"), null);
});

test("登録済み件数は都道府県別・エリア別に数え、同名の市は県で区別する（#1096）", () => {
  const spots = [
    { prefCode: 27, name: "大阪市北区" },
    { prefCode: 27, name: "堺市" },
    { prefCode: 29, name: "奈良市" },
  ];
  const counts = registeredByPref(spots);
  assert.equal(counts.get(27), 2);
  assert.equal(registeredInArea(areaById("kinki")!, counts), 3);
  assert.equal(registeredInArea(areaById("kanto")!, counts), 0);
  const entries = parseMuniEntries(SAMPLE);
  const osaka = entries.find((e) => e.name === "大阪市")!;
  assert.equal(isRegisteredMunicipality(osaka, spots), true);
  assert.equal(isRegisteredMunicipality(osaka, [{ prefCode: 13, name: "大阪市" }]), false);
  assert.equal(isRegisteredMunicipality(entries.find((e) => e.name === "奈良市")!, spots), true);
});
