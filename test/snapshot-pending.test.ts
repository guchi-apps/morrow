import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

/** 取得中の画面を控えに残さない印は、WebとiOSの殻で二重に持つ（#1433）。 */
test("控えを保存しない印がWebと殻で一致する", () => {
  const web = readFileSync("src/components/pending/pending-view.tsx", "utf8");
  const shell = readFileSync("ios/Morrow/WebViewModel.swift", "utf8");
  assert.match(web, /data-snapshot-pending=\{/);
  assert.match(shell, /querySelector\('\[data-snapshot-pending\]'\)/);
});
