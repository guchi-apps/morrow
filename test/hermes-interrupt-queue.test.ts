import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  addPendingInterrupt,
  deliverInterrupts,
  flushInterrupts,
  interruptOutcome,
  listPendingInterrupts,
  removePendingInterrupt,
  type InterruptStorage,
} from "@/lib/hermes/interrupt-queue";

function fakeStorage(): InterruptStorage {
  const map = new Map<string, string>();
  return { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => void map.set(k, v) };
}

describe("interruptOutcome", () => {
  it("成功と404は止まったとみなし、通信失敗・5xx・401は再送する", () => {
    assert.equal(interruptOutcome(200), "done");
    assert.equal(interruptOutcome(404), "done");
    assert.equal(interruptOutcome(null), "retry");
    assert.equal(interruptOutcome(502), "retry");
    assert.equal(interruptOutcome(401), "retry");
  });
});

describe("pending interrupts", () => {
  it("interruptが失敗したら控えが残り、次の再送で成功すると消える", async () => {
    const storage = fakeStorage();
    addPendingInterrupt(storage, "turn-1");
    assert.equal(await flushInterrupts(storage, async () => null), true);
    assert.deepEqual(listPendingInterrupts(storage), ["turn-1"]);
    assert.equal(await flushInterrupts(storage, async () => 200), false);
    assert.deepEqual(listPendingInterrupts(storage), []);
  });

  it("send が例外を投げても控えは残る", async () => {
    const storage = fakeStorage();
    addPendingInterrupt(storage, "turn-2");
    assert.equal(
      await flushInterrupts(storage, async () => {
        throw new Error("offline");
      }),
      true,
    );
    removePendingInterrupt(storage, "turn-2");
  });

  it("形の違うidは控えない・重複は1件にまとめる", () => {
    const storage = fakeStorage();
    addPendingInterrupt(storage, "../x");
    addPendingInterrupt(storage, "a");
    addPendingInterrupt(storage, "a");
    assert.deepEqual(listPendingInterrupts(storage), ["a"]);
    removePendingInterrupt(storage, "a");
    assert.deepEqual(listPendingInterrupts(storage), []);
  });
});

describe("deliverInterrupts（止める。#1357）", () => {
  it("すぐ届けば受信を閉じない", async () => {
    const storage = fakeStorage();
    addPendingInterrupt(storage, "t1");
    let releases = 0;
    const result = await deliverInterrupts({ storage, send: async () => 200, releaseStream: () => void (releases += 1), releaseAfterMs: 50 });
    assert.deepEqual(result, { delivered: true, released: false });
    assert.equal(releases, 0);
    assert.deepEqual(listPendingInterrupts(storage), []);
  });

  it("送信が上限の後ろで待たされていたら、受信を閉じた時点で出ていく", async () => {
    const storage = fakeStorage();
    addPendingInterrupt(storage, "t2");
    // 受信を閉じるまで送信が返らない（同時接続の上限で待たされている）
    let free: () => void = () => {};
    const slot = new Promise<void>((resolve) => {
      free = resolve;
    });
    let calls = 0;
    const result = await deliverInterrupts({
      storage,
      send: async () => {
        calls += 1;
        await slot;
        return 200;
      },
      releaseStream: () => free(),
      releaseAfterMs: 10,
    });
    assert.deepEqual(result, { delivered: true, released: true });
    assert.equal(calls, 1);
    assert.deepEqual(listPendingInterrupts(storage), []);
  });

  it("失敗が先に返ったら、受信を閉じて1度だけ送り直す", async () => {
    const storage = fakeStorage();
    addPendingInterrupt(storage, "t3");
    const statuses: (number | null)[] = [null, 200];
    let releases = 0;
    const result = await deliverInterrupts({ storage, send: async () => statuses.shift() ?? null, releaseStream: () => void (releases += 1), releaseAfterMs: 1000 });
    assert.deepEqual(result, { delivered: true, released: true });
    assert.equal(releases, 1);
  });

  it("送り直しても届かなければ控えを残す（受信を閉じるのは1度だけ）", async () => {
    const storage = fakeStorage();
    addPendingInterrupt(storage, "t4");
    let releases = 0;
    const result = await deliverInterrupts({ storage, send: async () => null, releaseStream: () => void (releases += 1), releaseAfterMs: 1000 });
    assert.deepEqual(result, { delivered: false, released: true });
    assert.equal(releases, 1);
    assert.deepEqual(listPendingInterrupts(storage), ["t4"]);
    removePendingInterrupt(storage, "t4");
  });
});
