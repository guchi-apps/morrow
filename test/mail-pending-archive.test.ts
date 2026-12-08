import assert from "node:assert/strict";
import { test } from "node:test";

import { PENDING_ARCHIVE_TTL_MS, createPendingStore, pendingIds, prunePending } from "../src/lib/mail/pending-archive.ts";

const entry = (opId: string, ids: string[], at = 0) => ({ opId, ids, markRead: false, at });

test("期限切れと形の違う控えは捨てる", () => {
  const list = [entry("a", ["m1"]), entry("b", ["m2"], 1000), { opId: "c" }, null];
  assert.deepEqual(prunePending(list, PENDING_ARCHIVE_TTL_MS).map((e) => e.opId), ["b"]);
  assert.deepEqual(prunePending("x", 0), []);
});

test("控えは保存され、戻した・ゴミ箱へ移したメールは外れる", () => {
  const data = new Map<string, string>();
  const storage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
  const store = createPendingStore(() => storage, () => 1);
  store.add(entry("a", ["m1", "m2"], 1));
  store.add(entry("b", ["m3"], 1));
  store.dropIds(["m1", "m3"]);
  // 開き直した画面（別のインスタンス）からも読める
  assert.deepEqual(createPendingStore(() => storage, () => 1).list(), [entry("a", ["m2"], 1)]);
  store.remove("a");
  assert.equal(store.get("a"), null);
});

test("保存先が使えなくてもメモリで動く", () => {
  const store = createPendingStore(() => {
    throw new Error("denied");
  }, () => 1);
  store.add(entry("a", ["m1"], 1));
  assert.equal(store.get("a")?.opId, "a");
});

test("控えにあるメールIDを一覧で隠す対象として返し、変わったら知らせる（#1518）", () => {
  const data = new Map<string, string>();
  const storage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
  const store = createPendingStore(() => storage, () => 1);
  let calls = 0;
  const off = store.subscribe(() => (calls += 1));
  store.add(entry("a", ["m1", "m2"], 1));
  store.add(entry("b", ["m3"], 1));
  assert.deepEqual([...pendingIds(store.list())].sort(), ["m1", "m2", "m3"]);
  store.remove("a");
  assert.deepEqual([...pendingIds(store.list())], ["m3"]);
  assert.equal(calls, 3);
  off();
  store.dropIds(["m3"]);
  assert.equal(calls, 3);
  assert.equal(pendingIds(store.list()).size, 0);
});

test("押し直したら、同じメールの結果未確認の控えは置き換える（#1522）", () => {
  const data = new Map<string, string>();
  const storage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
  const store = createPendingStore(() => storage, () => 1);
  store.add(entry("a", ["m1", "m2"], 1));
  store.add(entry("b", ["m3"], 1));
  store.setUnconfirmed("a", true);
  // 結果待ちの控え（b）は、同じメールを押し直しても残す
  store.add(entry("c", ["m1", "m3"], 1));
  assert.deepEqual(
    store.list().map((e) => [e.opId, e.ids]),
    [["b", ["m3"]], ["a", ["m2"]], ["c", ["m1", "m3"]]],
  );
});
