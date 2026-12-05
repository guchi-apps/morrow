import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseMailMessageResponse } from "@/lib/mail/contract";
import { collectLinkedMails, LINKED_MAIL_MAX, parseLinkedQuery } from "@/lib/mail/linked-core";

/** 予定・移動に紐づけたメールをYoteiFlowへ返す口（#1417）の、DB・ネットワークに触れない部分。 */

describe("parseLinkedQuery", () => {
  const params = (q: string) => parseLinkedQuery(new URLSearchParams(q));
  it("owner・kind・targetId がそろえば読む", () => {
    assert.deepEqual(params("owner=a%40example.com&kind=travel&targetId=t1"), { owner: "a@example.com", kind: "travel", targetId: "t1" });
  });
  it("欠け・タスク・不正なidは読まない", () => {
    assert.equal(params("kind=event&targetId=e1"), null);
    assert.equal(params("owner=a%40example.com&kind=task&targetId=e1"), null);
    assert.equal(params("owner=a%40example.com&kind=event&targetId="), null);
    assert.equal(params("owner=a%40example.com&kind=event&targetId=a%20b"), null);
  });
  it("保存できる長さを超えるidも400にせず読む（呼び出し側が空で返す。#1429）", () => {
    assert.equal(params(`owner=a%40example.com&kind=event&targetId=${"e".repeat(200)}`)?.targetId.length, 200);
    assert.equal(params(`owner=a%40example.com&kind=event&targetId=${"e".repeat(1025)}`), null);
  });
});

describe("collectLinkedMails", () => {
  const row = (messageId: string) => ({ messageId, rfcMessageId: null });
  const okMail = (id: string) => ({ ok: true as const, id, subject: "件名", from: "差出人", receivedAt: 0 });

  it("成功・見つからない・失敗を行ごとに分け、ok以外は中身をnullにする", async () => {
    const mails = await collectLinkedMails([row("a"), row("b"), row("c"), row("d")], async ({ messageId }) => {
      if (messageId === "a") return okMail("main~new");
      if (messageId === "b") return { ok: false, kind: "not_found" };
      if (messageId === "c") return { ok: false, kind: "unreachable" };
      throw new Error("boom");
    });
    assert.deepEqual(mails, [
      { messageId: "main~new", status: "ok", subject: "件名", from: "差出人", receivedAt: "1970-01-01T00:00:00.000Z" },
      { messageId: "b", status: "not_found", subject: null, from: null, receivedAt: null },
      { messageId: "c", status: "error", subject: null, from: null, receivedAt: null },
      { messageId: "d", status: "error", subject: null, from: null, receivedAt: null },
    ]);
  });

  it("遅い1件は打ち切ってその行だけerrorにし、signalを中断する", async () => {
    let aborted = false;
    const mails = await collectLinkedMails(
      [row("fast"), row("slow")],
      ({ messageId }, signal) => {
        if (messageId === "fast") return Promise.resolve(okMail("fast"));
        signal.addEventListener("abort", () => (aborted = true));
        return new Promise(() => undefined);
      },
      20,
    );
    assert.deepEqual(mails.map((m) => m.status), ["ok", "error"]);
    assert.equal(aborted, true);
  });

  it("10件までにし、同じ今のIDは1件にまとめる", async () => {
    let calls = 0;
    const many = Array.from({ length: LINKED_MAIL_MAX + 3 }, (_, i) => row(`m${i}`));
    const mails = await collectLinkedMails(many, async () => {
      calls += 1;
      return okMail("same");
    });
    assert.equal(calls, LINKED_MAIL_MAX);
    assert.equal(mails.length, 1);
  });
});

/** aide#967（実装中の差分を2026-12-05に確認）: 本文の応答の `message.rfcMessageId`。 */
describe("rfcMessageId の契約", () => {
  const response = (extra: Record<string, unknown>) => ({ ok: true, owner: "o@example.com", message: { id: "m1", ...extra } });
  it("返る値はそのまま、無い（古いAIDE）・制御文字入りはnull", () => {
    assert.equal(parseMailMessageResponse(response({ rfcMessageId: "<a+b@example.com>" }))?.message.rfcMessageId, "<a+b@example.com>");
    assert.equal(parseMailMessageResponse(response({}))?.message.rfcMessageId, null);
    assert.equal(parseMailMessageResponse(response({ rfcMessageId: "a\r\nb" }))?.message.rfcMessageId, null);
  });
});
