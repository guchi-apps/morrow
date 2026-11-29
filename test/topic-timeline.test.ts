import assert from "node:assert/strict";
import test from "node:test";

import { BATCH_GAP_MS, buildTimeline, unreadCount } from "../src/lib/topic-timeline.ts";

const at = (minutesAgo: number, seconds = 0) => new Date(Date.UTC(2026, 8, 30, 12, 0, 0) - minutesAgo * 60_000 + seconds * 1000);
const row = (id: string, createdAt: Date) => ({ id, createdAt });

/** 回ごとの記事id。未読には `*` を付ける。 */
const shape = (batches: ReturnType<typeof buildTimeline>) =>
  batches.map((batch) => batch.rows.map(({ row, unread }) => (unread ? `${row.id}*` : row.id)));

test("同じ回のinsertのずれ（数秒）は1つの回にまとめる", () => {
  const rows = [row("a", at(20, 0)), row("b", at(20, 3)), row("c", at(20, 6))];
  assert.deepEqual(shape(buildTimeline(rows, null)), [["c", "b", "a"]]);
});

test("間隔が2分を超えたら別の回にする（ちょうど2分は同じ回）", () => {
  const same = [row("a", at(10)), row("b", new Date(at(10).getTime() - BATCH_GAP_MS))];
  assert.deepEqual(shape(buildTimeline(same, null)), [["a", "b"]]);
  const split = [row("a", at(10)), row("b", new Date(at(10).getTime() - BATCH_GAP_MS - 1))];
  assert.deepEqual(shape(buildTimeline(split, null)), [["a"], ["b"]]);
});

test("回は最も古い取り込み時刻を持つ", () => {
  const [batch] = buildTimeline([row("a", at(20, 0)), row("b", at(20, 5))], null);
  assert.equal(batch.startedAt.getTime(), at(20, 0).getTime());
});

test("seenAtより後に取り込んだ記事だけが未読", () => {
  const rows = [row("new1", at(5)), row("new2", at(6)), row("old1", at(300)), row("old2", at(301))];
  assert.deepEqual(shape(buildTimeline(rows, at(120))), [["new1*", "new2*"], ["old1", "old2"]]);
});

test("seenAtちょうどの記事は既読（>で判定する）", () => {
  assert.deepEqual(shape(buildTimeline([row("a", at(120))], at(120))), [["a"]]);
});

test("同時刻の並びはidで固定される", () => {
  const same = at(5);
  assert.deepEqual(shape(buildTimeline([row("b", same), row("a", same)], null)), [["a", "b"]]);
});

test("unreadCountは境目より後に取り込んだ件数を数える", () => {
  const rows = [row("a", at(5)), row("b", at(200))];
  assert.equal(unreadCount(rows, at(120)), 1);
  assert.equal(unreadCount(rows, null), 0);
});
