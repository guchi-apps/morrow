import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { clarifyInputKind, controlFor, isFoldedField, normalizeNumberInput, paymentMethodNames } from "@/lib/hermes/field-input-core";
import { applyEdits, buildToolArgs, normalizeProposal, parseProposalEvent, proposalView, withSessionMail } from "@/lib/hermes/proposal-core";

const field = (key: string, kind: string, required = true, options: string[] | null = null) => ({ key, kind, required, options });

describe("normalizeNumberInput", () => {
  it("全角・桁区切り・円記号を整える", () => {
    assert.equal(normalizeNumberInput("１，２３４円"), "1234");
    assert.equal(normalizeNumberInput("¥ 12,000"), "12000");
    assert.equal(normalizeNumberInput("12．5"), "12.5");
  });
  it("数字でない残りと小数点は消さない（別の値に化けさせない）", () => {
    assert.equal(normalizeNumberInput("470.5"), "470.5");
    assert.equal(normalizeNumberInput("約470"), "約470");
  });
});

describe("controlFor", () => {
  it("項目に合わせた部品を選ぶ", () => {
    assert.equal(controlFor(field("date", "date"), "import_payment").type, "date");
    assert.deepEqual(controlFor(field("amount", "number"), "import_payment"), { type: "number", decimal: false, yen: true });
    assert.deepEqual(controlFor(field("amount", "number"), "create_subscription"), { type: "number", decimal: true, yen: false });
    assert.equal(controlFor(field("billingDay", "int"), "create_subscription").type, "select");
    assert.equal(controlFor(field("billingInterval", "int"), "create_subscription").type, "number");
    assert.equal(controlFor(field("originalCurrency", "text", false), "import_payment").type, "select");
    assert.equal(controlFor(field("paymentMethodName", "text"), "create_subscription").type, "paymentMethod");
    assert.equal(controlFor(field("place", "text"), "import_payment").type, "text");
  });
  it("任意の欄は空を選べ、必須の欄は選べない", () => {
    const optional = controlFor(field("autoRenew", "bool", false), "update_subscription");
    assert.ok(optional.type === "select" && optional.emptyLabel === "変更しない" && optional.boolean);
    const required = controlFor(field("currency", "enum", true, ["JPY", "USD"]), "create_subscription");
    assert.ok(required.type === "select" && required.emptyLabel === null);
  });
});

describe("isFoldedField", () => {
  const empty = { key: "usage", value: null, editable: true, required: false, needsCheck: false };
  it("空の任意項目だけを畳む", () => {
    assert.equal(isFoldedField(empty, "import_payment"), true);
    assert.equal(isFoldedField({ ...empty, value: "250kWh" }, "import_payment"), false);
    assert.equal(isFoldedField({ ...empty, required: true }, "import_payment"), false);
  });
  it("条件で必須になる欄とIssueの起案は畳まない", () => {
    assert.equal(isFoldedField({ ...empty, key: "billingMonth" }, "create_subscription"), false);
    assert.equal(isFoldedField({ ...empty, key: "labels" }, "create_issue"), false);
  });
});

describe("clarifyInputKind", () => {
  const ask = (question: string, choices: string[] | null = null) => clarifyInputKind({ question, choices });
  it("日付と金額の質問を見分ける", () => {
    assert.equal(ask("支払日はいつですか？"), "date");
    assert.equal(ask("いつの支払いですか？"), "date");
    assert.equal(ask("日付を教えてください"), "date");
    assert.equal(ask("金額はいくらですか？"), "amount");
  });
  it("選択肢あり・両方・毎月の支払日・無関係な質問は文章のまま", () => {
    assert.equal(ask("いつの支払いですか？", ["今日", "昨日"]), null);
    assert.equal(ask("日付と金額を教えてください"), null);
    assert.equal(ask("毎月の支払日は何日ですか？"), null);
    assert.equal(ask("何時からにしますか？"), null);
    assert.equal(ask("支払先はどこですか？"), null);
  });
});

describe("paymentMethodNames", () => {
  it("重複と空を除く", () => {
    assert.deepEqual(paymentMethodNames([{ paymentMethod: "A" }, { paymentMethod: null }, { paymentMethod: "A" }, { paymentMethod: " B " }]), ["A", "B"]);
  });
});

describe("withSessionMail", () => {
  const event = (args: Record<string, unknown>) => parseProposalEvent("mcp_morrow_morrow_propose_action", { tool: "import_payment", args, summary: "" })!;
  const filled = { place: "JCB", name: "スマホ保険", amount: 470, date: "2026-11-30" };

  it("元メールのidが無ければ会話のメールを入れて実行できるようにする", () => {
    const result = withSessionMail(event(filled), "m-1");
    assert.equal(result.args.values.gmailMessageId, "m-1");
    assert.deepEqual(result.missing, []);
    assert.equal(buildToolArgs("import_payment", result.args.values).ok, true);
    const view = proposalView({ id: "p", tool: "import_payment", status: "pending", expiresAt: new Date(), outcome: null, args: result.args });
    assert.equal(view?.canExecute, true);
  });
  it("Hermesの値があれば変えず、メールの会話でなければ入れない", () => {
    assert.equal(withSessionMail(event({ ...filled, gmailMessageId: "m-2" }), "m-1").args.values.gmailMessageId, "m-2");
    assert.equal(withSessionMail(event(filled), null).args.values.gmailMessageId, null);
  });
  it("カードで直しても元メールは差し替えられない", () => {
    const stored = normalizeProposal("import_payment", { ...filled, gmailMessageId: "m-1" })!.values;
    assert.equal(applyEdits("import_payment", stored, { gmailMessageId: "x" }).gmailMessageId, "m-1");
  });
});
