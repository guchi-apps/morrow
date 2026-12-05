import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import {
  MAIL_LIST_FRESH_MS,
  MAIL_LIST_STALE_MS,
  cachedMailList,
  invalidateMailList,
  mailListKey,
  patchMailList,
  resetMailListCache,
} from "../src/lib/mail/list-cache.ts";

type Page = { partial: boolean; messages: string[] };
const ok = (messages: string[], partial = false) => ({ ok: true as const, value: { partial, messages } });

beforeEach(() => resetMailListCache());

function counter(results: Array<ReturnType<typeof ok> | { ok: false }>) {
  let calls = 0;
  const fetcher = async () => results[Math.min(calls++, results.length - 1)] as { ok: true; value: Page } | { ok: false };
  return { fetcher, calls: () => calls };
}

test("新鮮な間は取り直さない", async () => {
  const c = counter([ok(["a"])]);
  const key = mailListKey("u", "e", "q");
  const t = Date.now();
  await cachedMailList("u", key, c.fetcher, t);
  await cachedMailList("u", key, c.fetcher, t + MAIL_LIST_FRESH_MS - 1);
  assert.equal(c.calls(), 1);
});

test("古い値は即返しつつ裏で取り直す", async () => {
  const c = counter([ok(["a"]), ok(["b"])]);
  const key = mailListKey("u", "e", "q");
  const t = Date.now();
  await cachedMailList("u", key, c.fetcher, t);
  const stale = await cachedMailList("u", key, c.fetcher, t + MAIL_LIST_FRESH_MS + 1);
  assert.deepEqual(stale.ok && stale.value.messages, ["a"]);
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(c.calls(), 2);
});

test("期限切れは待って取り直す", async () => {
  const c = counter([ok(["a"]), ok(["b"])]);
  const key = mailListKey("u", "e", "q");
  const t = Date.now();
  await cachedMailList("u", key, c.fetcher, t);
  const r = await cachedMailList("u", key, c.fetcher, t + MAIL_LIST_STALE_MS + 1);
  assert.deepEqual(r.ok && r.value.messages, ["b"]);
});

test("partial・失敗は保存しない", async () => {
  const p = counter([ok(["a"], true), ok(["b"])]);
  const key = mailListKey("u", "e", "p");
  await cachedMailList("u", key, p.fetcher);
  const r = await cachedMailList("u", key, p.fetcher);
  assert.deepEqual(r.ok && r.value.messages, ["b"]);
  const f = counter([{ ok: false }, ok(["c"])]);
  const key2 = mailListKey("u", "e", "f");
  await cachedMailList("u", key2, f.fetcher);
  const r2 = await cachedMailList("u", key2, f.fetcher);
  assert.equal(r2.ok, true);
  assert.equal(f.calls(), 2);
});

test("破棄すると取り直し、取得中の古い結果は保存されない", async () => {
  const key = mailListKey("u", "e", "q");
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const slow = async () => {
    await gate;
    return ok(["old"]);
  };
  const pending = cachedMailList("u", key, slow);
  invalidateMailList("u");
  release();
  await pending;
  const c = counter([ok(["new"])]);
  const r = await cachedMailList("u", key, c.fetcher);
  assert.deepEqual(r.ok && r.value.messages, ["new"]);
  assert.equal(c.calls(), 1);
});

test("利用者・メールが違えば共有しない／返却値の書き換えは共有値に影響しない", async () => {
  const c = counter([ok(["a"])]);
  await cachedMailList("u1", mailListKey("u1", "e", "q"), c.fetcher);
  await cachedMailList("u2", mailListKey("u2", "e", "q"), c.fetcher);
  assert.equal(c.calls(), 2);
  const key = mailListKey("u1", "e", "q");
  const first = await cachedMailList("u1", key, c.fetcher);
  if (first.ok) first.value.messages = [];
  const again = await cachedMailList("u1", key, c.fetcher);
  assert.deepEqual(again.ok && again.value.messages, ["a"]);
});

type Row = { id: string; unread: boolean; labelIds: string[] };
const row = (id: string): Row => ({ id, unread: true, labelIds: ["INBOX", "UNREAD"] });
const rowsOk = (messages: Row[], partial = false) => ({ ok: true as const, value: { partial, messages } });
const viewKey = (view: string) => mailListKey("u", "e", JSON.stringify([view, null, null, "", null]));

test("既読・アーカイブは捨てずに反映し、古い印を付けて返す", async () => {
  const t = Date.now();
  const original = [row("a"), row("b")];
  let calls = 0;
  const fetcher = async () => {
    calls++;
    return rowsOk([row("a"), row("b")]);
  };
  await cachedMailList("u", viewKey("inbox"), async () => rowsOk(original), t);
  patchMailList("u", "read", ["a"], t + 1);
  patchMailList("u", "archive", ["b"], t + 2);
  const r = await cachedMailList("u", viewKey("inbox"), fetcher, t + 3);
  assert.ok(r.ok);
  assert.equal(r.value.stale, true);
  assert.deepEqual(r.value.messages, [
    { id: "a", unread: false, labelIds: ["INBOX"] },
    { id: "b", unread: true, labelIds: ["UNREAD"] },
  ]);
  assert.equal(original[0]?.unread, true, "元の行は書き換えない");
  assert.equal(calls, 1, "裏で取り直す");
});

test("反映前の値が返ってきた取り直しにも、直近の操作を当てる", async () => {
  const t = Date.now();
  await cachedMailList("u", viewKey("unread"), async () => rowsOk([row("a")]), t);
  patchMailList("u", "read", ["a"], t + 1);
  const r = await cachedMailList("u", viewKey("unread"), async () => rowsOk([row("a")]), t + 2, { waitFresh: true });
  assert.ok(r.ok);
  assert.deepEqual(r.value.messages, []);
  assert.equal(r.value.stale, undefined);
  const later = await cachedMailList("u", viewKey("unread"), async () => rowsOk([row("a")]), t + 3 + MAIL_LIST_STALE_MS);
  assert.ok(later.ok);
  assert.equal(later.value.messages.length, 1, "覚えている期限を過ぎたら当てない");
});

test("未読に戻すと既読の反映は打ち消し、未読ビューは捨てる", async () => {
  const t = Date.now();
  await cachedMailList("u", viewKey("unread"), async () => rowsOk([row("a")]), t);
  patchMailList("u", "read", ["a"], t + 1);
  patchMailList("u", "unread", ["a"], t + 2);
  const r = await cachedMailList("u", viewKey("unread"), async () => rowsOk([row("a")]), t + 3);
  assert.ok(r.ok);
  assert.equal(r.value.stale, undefined);
  assert.equal(r.value.messages.length, 1);
});

test("取り直しを待った回が失敗・欠落なら、古い値も捨てる", async () => {
  const t = Date.now();
  const key = viewKey("inbox");
  await cachedMailList("u", key, async () => rowsOk([row("a")]), t);
  patchMailList("u", "read", ["a"], t + 1);
  const failed = await cachedMailList("u", key, async () => ({ ok: false as const }), t + 2, { waitFresh: true });
  assert.equal(failed.ok, false);
  const next = await cachedMailList("u", key, async () => rowsOk([row("z")]), t + 3);
  assert.ok(next.ok);
  assert.equal((next.value.messages as Row[])[0]?.id, "z");
});

test("操作の前に走り出した取得は保存しない", async () => {
  const t = Date.now();
  const key = viewKey("inbox");
  let release: (v: ReturnType<typeof rowsOk>) => void = () => undefined;
  const running = cachedMailList("u", key, () => new Promise<ReturnType<typeof rowsOk>>((r) => (release = r)), t);
  patchMailList("u", "read", ["a"], t + 1);
  release(rowsOk([row("old")]));
  await running;
  const next = await cachedMailList("u", key, async () => rowsOk([row("new")]), t + 2);
  assert.ok(next.ok);
  assert.equal((next.value.messages as Row[])[0]?.id, "new");
});

test("アーカイブした未読は、未読ビューの行に残さない（未読件数に数えない。#1403）", async () => {
  resetMailListCache();
  const t = 1_000_000;
  await cachedMailList("u", viewKey("unread"), async () => rowsOk([row("a"), row("b")]), t);
  patchMailList("u", "archive", ["a"], t + 1);
  const r = await cachedMailList("u", viewKey("unread"), async () => rowsOk([row("a"), row("b")]), t + 2);
  assert.ok(r.ok);
  assert.deepEqual(r.value.messages, [row("b")]);
});
