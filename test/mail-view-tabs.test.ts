import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// 押した瞬間の反映（#1053）は MailViewTabs が持つ。タブを別に直書きすると、部品は残ったまま効かなくなる（#1450）。
const search = readFileSync(new URL("../src/components/mail/mail-search.tsx", import.meta.url), "utf8");

test("一覧の表示切替は MailViewTabs で描き、押下状態をつなぐ", () => {
  assert.match(search, /<MailViewTabs [^>]*pending=\{pendingView\}[^>]*onSelect=\{setPendingView\}/);
  assert.doesNotMatch(search, /tabs\.map\(/);
});
