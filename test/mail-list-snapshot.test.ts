import assert from "node:assert/strict";
import { test } from "node:test";

import {
  LIST_SNAPSHOT_TTL_MS,
  applyArchiveToListSnapshots,
  applyToListSnapshots,
  readListSnapshot,
  saveListSnapshot,
} from "../src/lib/mail/list-snapshot.ts";

const row = (id: string) => ({ id, unread: true, labelIds: ["INBOX", "UNREAD"] });

test("表示とアカウントが一致する控えだけを、期限内に返す", () => {
  saveListSnapshot("inbox", null, { rows: [row("a")], nowMs: 1000 });
  assert.equal(readListSnapshot("inbox", null, 2000)?.rows.length, 1);
  assert.equal(readListSnapshot("all", null, 2000), null);
  assert.equal(readListSnapshot("inbox", "main", 2000), null);
  assert.equal(readListSnapshot("inbox", null, 1000 + LIST_SNAPSHOT_TTL_MS), null);
});

test("整理操作を控えへ反映する", () => {
  saveListSnapshot("inbox", null, { rows: [row("a")], nowMs: 1000 });
  saveListSnapshot("unread", null, { rows: [row("a")], nowMs: 1000 });
  applyToListSnapshots("read", ["a"]);
  assert.deepEqual(readListSnapshot("inbox", null, 2000)?.rows, [{ id: "a", unread: false, labelIds: ["INBOX"] }]);
  assert.deepEqual(readListSnapshot("unread", null, 2000)?.rows, []);
  applyToListSnapshots("unread", ["a"]);
  assert.equal(readListSnapshot("unread", null, 2000), null);
  applyToListSnapshots("inbox", ["a"]);
  assert.equal(readListSnapshot("inbox", null, 2000), null);
});

test("サーバー側のアーカイブは、成功なら控えへ反映し、そうでなければ控えを捨てる（#1403）", () => {
  saveListSnapshot("inbox", null, { rows: [row("a"), row("b")], nowMs: 1000 });
  saveListSnapshot("unread", null, { rows: [row("a"), row("b")], nowMs: 1000 });
  applyArchiveToListSnapshots(["a"], true);
  assert.deepEqual(readListSnapshot("inbox", null, 2000)?.rows, [{ id: "a", unread: false, labelIds: [] }, row("b")]);
  assert.deepEqual(readListSnapshot("unread", null, 2000)?.rows, [row("b")]);
  applyArchiveToListSnapshots(["b"], false);
  assert.equal(readListSnapshot("inbox", null, 2000), null);
});
