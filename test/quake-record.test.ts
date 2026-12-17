import assert from "node:assert/strict";
import { test } from "node:test";

import { recordThenSend } from "@/lib/quake/record-core";

type Row = { intensity: number };

function setup() {
  const unsent = new Set<string>();
  const db = { row: null as Row | null, sent: 0, renews: [] as boolean[] };
  const fail = { create: null as unknown, createAfterCommit: false, update: false, send: false };
  const run = (intensity: number) =>
    recordThenSend<Row>({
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
  return { unsent, db, fail, run };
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
