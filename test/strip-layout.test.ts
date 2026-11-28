import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { stripBands } from "@/lib/weather/strip-layout";

const cells = [
  { date: "2026-11-28", place: "移動" },
  { date: "2026-11-28", place: "自宅" },
  { date: "2026-11-28", place: "自宅" },
  { date: "2026-11-29", place: "自宅" },
  { date: "2026-11-29", place: "自宅" },
];

describe("stripBands", () => {
  it("同じ場所でも日付をまたいではつなげない", () => {
    assert.deepEqual(
      stripBands(cells, (cell) => cell.place).map(({ start, span }) => [start, span]),
      [[0, 1], [1, 2], [3, 2]],
    );
  });

  it("鍵が同じなら日付ごとに1本になる", () => {
    assert.deepEqual(
      stripBands(cells, () => "").map(({ cell, span }) => [cell.date, span]),
      [["2026-11-28", 3], ["2026-11-29", 2]],
    );
  });
});
