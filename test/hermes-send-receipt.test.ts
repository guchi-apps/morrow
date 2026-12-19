import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { confirmDelivery, newSendId } from "../src/lib/hermes/send-confirm.ts";
import { beginReceipt, isSendId, readReceipt, RECEIPT_TTL_MS, settleReceipt, startReceipt, stopReceipt, type SendReceipt } from "../src/lib/hermes/send-receipt.ts";

describe("送信の受付状況（#1763）", () => {
  it("準備中から開始へ進み、処理の終わりで上書きしない", () => {
    beginReceipt("user-a", "send-0001");
    assert.deepEqual(readReceipt("user-a", "send-0001"), { state: "preparing" });
    startReceipt("user-a", "send-0001", "turn-1");
    settleReceipt("user-a", "send-0001");
    assert.deepEqual(readReceipt("user-a", "send-0001"), { state: "started", turnId: "turn-1" });
  });

  it("ターンを始めずに終えたら未送信", () => {
    beginReceipt("user-a", "send-0002");
    settleReceipt("user-a", "send-0002");
    assert.deepEqual(readReceipt("user-a", "send-0002"), { state: "not_sent" });
  });

  it("切断で止めた回は、処理の終わりで上書きせず、止めたと返す", async () => {
    beginReceipt("user-a", "send-0004");
    stopReceipt("user-a", "send-0004");
    settleReceipt("user-a", "send-0004");
    assert.deepEqual(readReceipt("user-a", "send-0004"), { state: "stopped" });
    const delivery = await confirmDelivery({
      signal: new AbortController().signal,
      ready: async () => {},
      sleep: async () => {},
      read: async () => readReceipt("user-a", "send-0004"),
    });
    assert.deepEqual(delivery, { state: "stopped" });
  });

  it("他の利用者の送信と、期限切れは引けない", () => {
    beginReceipt("user-a", "send-0003", 0);
    assert.deepEqual(readReceipt("user-b", "send-0003", 1), { state: "unknown" });
    assert.deepEqual(readReceipt("user-a", "send-0003", RECEIPT_TTL_MS), { state: "unknown" });
  });

  it("画面が作る送信idはサーバーの形に合う", () => {
    assert.ok(isSendId(newSendId()));
    assert.ok(!isSendId("a/../b-1234"));
  });
});

describe("届いたかの確認（#1763）", () => {
  const confirm = (answers: (SendReceipt | null)[], signal = new AbortController().signal) =>
    confirmDelivery({
      signal,
      ready: async () => {},
      sleep: async () => {},
      // 尽きたら最後の答えを返し続ける
      read: async () => (answers.length > 1 ? answers.shift()! : answers[0]),
    });

  it("通信の失敗と準備中をはさんでも、開始を待つ", async () => {
    assert.deepEqual(await confirm([null, { state: "preparing" }, { state: "started", turnId: "turn-1" }]), {
      state: "delivered",
      turnId: "turn-1",
    });
  });

  it("未送信はそのまま返す", async () => {
    assert.deepEqual(await confirm([{ state: "not_sent" }]), { state: "not_sent" });
  });

  it("記録が無い・通信できないままなら、確かめられないとする", async () => {
    assert.deepEqual(await confirm([{ state: "unknown" }]), { state: "unconfirmed" });
    assert.deepEqual(await confirm([null]), { state: "unconfirmed" });
  });

  it("中断されたら問い合わせない", async () => {
    const controller = new AbortController();
    controller.abort();
    assert.deepEqual(await confirm([{ state: "started", turnId: "turn-1" }], controller.signal), { state: "unconfirmed" });
  });
});
