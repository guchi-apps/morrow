import assert from "node:assert/strict";
import { test } from "node:test";

import { followArchive, type Reply } from "../src/lib/mail/archive-follow.ts";
import { PENDING_ARCHIVE_TTL_MS, createPendingStore, pendingIds } from "../src/lib/mail/pending-archive.ts";

type Step = { reply: Reply; elapse?: number; drop?: boolean };

/** `steps` の順に応答する。`elapse` は返事までに経った時間、`drop` は返事を待つ間の取り下げ。 */
function setup(steps: Step[]) {
  let clock = 0;
  let sent = 0;
  const data = new Map<string, string>();
  const storage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
  const store = createPendingStore(() => storage, () => clock);
  const entry = { opId: "op", ids: ["m1"], markRead: false, at: 0 };
  store.add(entry);
  const run = (pauseElapse = 0) =>
    followArchive(entry, {
      get: store.get,
      remove: store.remove,
      setUnconfirmed: store.setUnconfirmed,
      now: () => clock,
      pause: async (ms) => void (clock += pauseElapse || ms),
      request: async () => {
        const step = steps[Math.min(sent, steps.length - 1)];
        sent += 1;
        clock += step.elapse ?? 0;
        if (step.drop) store.dropIds(["m1"]);
        return step.reply;
      },
    });
  return { run, store, sent: () => sent };
}

const done: Reply = { ok: true, done: "アーカイブしました" };
const refused: Reply = { ok: false, error: "操作できませんでした: 拒否" };
const offline: Reply = { ok: false, error: "通信できませんでした", unknown: true };

test("裏にいる間に期限が切れた回は expired で、再送しない", async () => {
  const t = setup([{ reply: "running" }]);
  assert.deepEqual(await t.run(PENDING_ARCHIVE_TTL_MS), { ok: false, gone: "expired" });
  assert.equal(t.sent(), 1);
});

test("待つ間に取り下げた回は withdrawn で、届いた結果も使わない", async () => {
  for (const reply of ["running", done, refused, offline] as const) {
    const t = setup([{ reply, drop: true }]);
    assert.deepEqual(await t.run(), { ok: false, gone: "withdrawn" });
    assert.equal(t.sent(), 1);
  }
});

test("期限を過ぎて通信できなかった回は expired、結果が届いた回はその結果", async () => {
  const lost = setup([{ reply: offline, elapse: PENDING_ARCHIVE_TTL_MS }]);
  assert.deepEqual(await lost.run(), { ok: false, gone: "expired" });
  for (const reply of [done, refused]) {
    assert.deepEqual(await setup([{ reply, elapse: PENDING_ARCHIVE_TTL_MS }]).run(), reply);
  }
});

test("AIDEの拒否と、期限内の通信失敗は失敗のまま返す", async () => {
  const no = setup([{ reply: refused }]);
  assert.deepEqual(await no.run(), refused);
  assert.equal(no.store.get("op"), null);

  const off = setup([{ reply: offline }]);
  assert.deepEqual(await off.run(), offline);
  assert.equal(off.sent(), 4);
  // 結果が分からない回は控えを残し、戻ったときに確かめ直せる
  assert.equal(off.store.get("op")?.opId, "op");
});

test("結果未確認の控えは一覧で隠さず、確かめ直す間はまた隠す（#1522）", async () => {
  const t = setup([{ reply: offline }, { reply: offline }, { reply: offline }, { reply: offline }, { reply: "running" }, { reply: done }]);
  await t.run();
  assert.equal(pendingIds(t.store.list()).size, 0);

  const again = t.run();
  assert.deepEqual([...pendingIds(t.store.list())], ["m1"]);
  assert.deepEqual(await again, done);
  assert.equal(t.store.get("op"), null);
});
