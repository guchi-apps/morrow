import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { DEFAULT_PALETTE, PALETTES, resolvePalette } from "../src/lib/palette.ts";

const css = readFileSync(new URL("../src/app/globals.css", import.meta.url), "utf8");

/** `[data-palette-preview="<id>"]` を含む規則が定義する変数名（出てきた順に、明るい側・暗い側）。 */
function blocksOf(id: string): string[][] {
  const pattern = new RegExp(`\\[data-palette-preview="${id}"\\] \\{([^}]*)\\}`, "g");
  return [...css.matchAll(pattern)].map((match) => [...match[1].matchAll(/(--[a-z-]+):/g)].map((name) => name[1]));
}

test("resolvePalette: 知らない値は既定へ落とす", () => {
  assert.equal(resolvePalette("ocean"), "ocean");
  for (const value of [undefined, null, "", "Ocean", "sakura", 1]) {
    assert.equal(resolvePalette(value), DEFAULT_PALETTE);
  }
});

test("globals.css: どの配色も明るい側と暗い側で同じ変数を上書きする", () => {
  const required = ["--accent", "--accent-surface", "--accent-foreground", "--rail", "--rail-active"];
  for (const { id } of PALETTES) {
    const blocks = blocksOf(id);
    assert.equal(blocks.length, 2, `${id}: 明るい側と暗い側の2つが要る`);
    for (const names of blocks) {
      for (const name of required) assert.ok(names.includes(name), `${id}: ${name} が無い`);
    }
    if (id === DEFAULT_PALETTE) continue;
    assert.deepEqual(blocks[0], blocks[1], `${id}: 片側だけの変数があると、暗い画面で明るい側の色が残る`);
    assert.ok(blocks[0].includes("--on-accent"), `${id}: --on-accent が無い`);
    assert.ok(css.includes(`:root[data-palette="${id}"]`), `${id}: 画面へ適用する規則が無い`);
  }
});
