import assert from "node:assert/strict";
import { test } from "node:test";

import { MAX_SEND_ATTEMPTS, RETRY_DELAYS_MS, recordEach, recordThenSend, type Retry } from "@/lib/quake/record-core";

type Row = { intensity: number };

function setup() {
  const unsent = new Map<string, Retry>();
  const clock = { now: 0, gaveUp: 0 };
  const db = { row: null as Row | null, sent: 0, renews: [] as boolean[] };
  const fail = { create: null as unknown, createAfterCommit: false, update: false, send: false };
  // 既定では呼ぶたびに最長の待ち時間を進める（待ち時間の確認は `now` を止めて `at` を使う）
  const at = (intensity: number) =>
    recordThenSend<Row>({
      now: () => clock.now,
      onGiveUp: () => void (clock.gaveUp += 1),
      key: "u:e:predicted",
      unsent,
      store: {
        find: async () => (db.row ? { ...db.row } : null),
        create: async () => {
          if (fail.create) throw fail.create;
          db.row = { intensity };
          if (fail.createAfterCommit) throw new Error("connection lost");
        },
        update: async (_existing, renew) => {
          if (fail.update) throw new Error("update failed");
          db.renews.push(renew);
          db.row = { intensity };
        },
        isDuplicate: (error) => (error as { code?: unknown }).code === "P2002",
      },
      shouldResend: (existing) => intensity > existing.intensity,
      send: async () => {
        if (fail.send) throw new Error("send failed");
        db.sent += 1;
      },
    });
  const run = (intensity: number) => {
    clock.now += RETRY_DELAYS_MS.at(-1) as number;
    return at(intensity);
  };
  return { unsent, db, fail, clock, at, run };
}

test("送り終えた控えがあれば送らない", async () => {
  const { db, run } = setup();
  await run(2);
  await run(2);
  assert.equal(db.sent, 1);
});

test("控えを作った後に送信が例外になった回は、再実行で送る", async () => {
  const { db, fail, run } = setup();
  fail.send = true;
  await assert.rejects(run(2), /send failed/);
  fail.send = false;
  await run(2);
  assert.equal(db.sent, 1);
  await run(2);
  assert.equal(db.sent, 1);
});

test("震度が上がって控えを更新した後に送信が例外になった回も、再実行で送る", async () => {
  const { db, fail, run } = setup();
  await run(2);
  fail.send = true;
  await assert.rejects(run(4), /send failed/);
  fail.send = false;
  await run(4);
  assert.equal(db.sent, 2);
});

test("一意制約違反以外のcreateの失敗は投げ、再実行で送る", async () => {
  const { db, fail, run } = setup();
  fail.create = new Error("db timeout");
  await assert.rejects(run(2), /db timeout/);
  fail.create = null;
  await run(2);
  assert.equal(db.sent, 1);
});

test("createは書けて応答だけ失われた回も、再実行で送る", async () => {
  const { db, fail, run } = setup();
  fail.createAfterCommit = true;
  await assert.rejects(run(2), /connection lost/);
  fail.createAfterCommit = false;
  await run(2);
  assert.equal(db.sent, 1);
});

test("updateの失敗は投げ、再実行で送る", async () => {
  const { db, fail, run } = setup();
  await run(2);
  fail.update = true;
  await assert.rejects(run(4), /update failed/);
  fail.update = false;
  await run(4);
  assert.equal(db.sent, 2);
});

test("一意制約違反は同時に作った側に任せて送らない", async () => {
  const { unsent, db, fail, run } = setup();
  fail.create = Object.assign(new Error("duplicate"), { code: "P2002" });
  await run(2);
  assert.equal(db.sent, 0);
  assert.equal(unsent.size, 0);
});

test("送信の再試行だけの回は、控えを新しい知らせとして書き直さない", async () => {
  const { db, fail, run } = setup();
  fail.send = true;
  await assert.rejects(run(2), /send failed/);
  fail.send = false;
  await run(2);
  assert.deepEqual(db.renews, [false]);
});

test("震度が上がった回だけ書き直し、その送信の再試行では書き直さない", async () => {
  const { db, fail, run } = setup();
  await run(2);
  fail.send = true;
  await assert.rejects(run(4), /send failed/);
  fail.send = false;
  await run(4);
  assert.deepEqual(db.renews, [true, false]);
});

test("失敗の後は間隔を広げ、待ち時間中は何もしない", async () => {
  const { db, fail, clock, at } = setup();
  fail.send = true;
  await assert.rejects(at(2), /send failed/);
  for (const delay of RETRY_DELAYS_MS.slice(0, 2)) {
    clock.now += delay - 1;
    assert.equal(await at(2), "waiting");
    clock.now += 1;
    await assert.rejects(at(2), /send failed/);
  }
  assert.deepEqual(db.renews, [false, false]);
});

test("送信の失敗は上限で打ち切る", async () => {
  const { db, fail, clock, run } = setup();
  fail.send = true;
  for (let i = 0; i < MAX_SEND_ATTEMPTS; i += 1) await assert.rejects(run(2), /send failed/);
  fail.send = false;
  assert.equal(await run(2), "done");
  assert.equal(db.sent, 0);
  assert.equal(clock.gaveUp, 1);
});

test("打ち切った後でも、震度が上がった回は待たずに送る", async () => {
  const { db, fail, at, run } = setup();
  fail.send = true;
  for (let i = 0; i < MAX_SEND_ATTEMPTS; i += 1) await assert.rejects(run(2), /send failed/);
  fail.send = false;
  await at(4);
  assert.equal(db.sent, 1);
});

test("出し直しの控えの更新が失敗し続けても、間隔を空ける", async () => {
  const { fail, at, run } = setup();
  await run(2);
  fail.update = true;
  await assert.rejects(at(4), /update failed/);
  assert.equal(await at(4), "waiting");
});

test("控えの読み書きの失敗は打ち切らない", async () => {
  const { db, fail, run } = setup();
  fail.create = new Error("db timeout");
  for (let i = 0; i < MAX_SEND_ATTEMPTS * 2; i += 1) await assert.rejects(run(2), /db timeout/);
  fail.create = null;
  await run(2);
  assert.equal(db.sent, 1);
});

test("待ち時間中の件があればまとめた結果は waiting になり、成功と区別できる", async () => {
  const handle = async (item: "done" | "waiting") => item;
  assert.equal(await recordEach(["done", "waiting", "done"], handle), "waiting");
  assert.equal(await recordEach(["done", "done"], handle), "done");
  assert.equal(await recordEach([], handle), "done");
});

test("1件が失敗しても残りを処理し、最初の失敗を投げる", async () => {
  const handled: number[] = [];
  const run = recordEach([1, 2, 3], async (item) => {
    handled.push(item);
    if (item < 3) throw new Error(`失敗${item}`);
    return "waiting";
  });
  await assert.rejects(run, /失敗1/);
  assert.deepEqual(handled, [1, 2, 3]);
});
