import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import {
  applyEdits,
  buildToolArgs,
  hermesNote,
  HERMES_PROPOSAL_TOOLS,
  mailIdsOf,
  idempotencyKeyFor,
  normalizeProposal,
  parseDeletePreview,
  parseProposalEvent,
  proposalView,
  issueLinkOf,
  readHermesOutcome,
  RETRY_SAFE,
  wireArgsFor,
  withSessionMail,
} from "@/lib/hermes/proposal-core";

/** Hermesの提案（#748）のうち、DB・ネットワークに触れない部分。 */

const payment = { gmailMessageId: "m-1", place: "関西電力", name: "電気料金", amount: 4820, date: "2026-11-05", confidence: 0.8 };
const del = { eventId: "e1", calendarId: "c1", title: "歯医者" };

describe("parseProposalEvent", () => {
  it("名前に接頭辞が付いても、引数がJSON文字列でも読む", () => {
    const a = parseProposalEvent("mcp_morrow_morrow_propose_action", { tool: "import_payment", args: payment, summary: "電気料金を登録" });
    assert.equal(a?.tool, "import_payment");
    assert.deepEqual(a?.missing, []);
    const b = parseProposalEvent("morrow_propose_action", JSON.stringify({ tool: "delete_event", args: JSON.stringify(del) }));
    assert.equal(b?.tool, "delete_event");
  });

  it("改名前の道具名（古いSOULからの提案）は今の名前として読む（#1263）", () => {
    for (const tool of ["aide_delete_event", "mcp_aide_aide_delete_event", "mcp__aide__delete_event"]) {
      assert.equal(parseProposalEvent("morrow_propose_action", { tool, args: del })?.tool, "delete_event", tool);
    }
  });

  it("改名前に保存した提案の行も表示・伝言できる（#1263）", () => {
    const row = { id: "p1", tool: "asset_manager_import_payment", status: "done", expiresAt: new Date(0), outcome: "imported", args: null };
    assert.equal(proposalView(row)?.tool, "import_payment");
    assert.match(hermesNote([row]), /家計簿への登録/);
  });

  it("表に無い道具・提案でない道具・壊れた形は捨てる", () => {
    assert.equal(parseProposalEvent("morrow_propose_action", { tool: "aide_zaim_payment", args: {} }), null);
    assert.equal(parseProposalEvent("morrow_propose_action", { tool: "create_event", args: {} }), null);
    assert.equal(parseProposalEvent("list_events", { tool: "delete_event", args: del }), null);
    assert.equal(parseProposalEvent("morrow_propose_action", "{"), null);
    assert.equal(parseProposalEvent("morrow_propose_action", { tool: "delete_event", args: "x" }), null);
  });

  it("読めない値は推測で埋めず、要確認にする", () => {
    const p = parseProposalEvent("morrow_propose_action", { tool: "import_payment", args: { ...payment, amount: "約5千円", date: "2026-02-30" } });
    assert.deepEqual(p?.missing.sort(), ["amount", "date"]);
    assert.equal(p?.args.values.amount, null);
  });
});

describe("buildToolArgs", () => {
  it("家計簿は gmailMessageId が無いと組み立てない", () => {
    const rest: Record<string, unknown> = { ...payment };
    delete rest.gmailMessageId;
    const n = normalizeProposal("import_payment", rest)!;
    assert.deepEqual(n.missing, ["gmailMessageId"]);
    assert.equal(buildToolArgs("import_payment", n.values).ok, false);
  });

  it("家計簿の引数にはメールid・確信度が入り、外貨は両方そろうときだけ", () => {
    const ok = buildToolArgs("import_payment", normalizeProposal("import_payment", { ...payment, originalAmount: 9.99 })!.values);
    assert.ok(ok.ok);
    if (ok.ok) {
      assert.equal(ok.args.gmailMessageId, "m-1");
      assert.equal(ok.args.confidence, 0.8);
      assert.equal("originalAmount" in ok.args, false);
    }
  });

  it("毎月払いの支払い月は落とし、毎年払いで無ければ要確認", () => {
    const base = { name: "X", paymentMethodName: "カード", startDate: "2026-11-01", amount: 980, currency: "JPY", billingInterval: 1, billingDay: 5, effectiveFrom: "2026-11-01" };
    assert.equal(normalizeProposal("create_subscription", { ...base, billingCycle: "MONTHLY", billingMonth: 3 })!.values.billingMonth, null);
    assert.deepEqual(normalizeProposal("create_subscription", { ...base, billingCycle: "YEARLY" })!.missing, ["billingMonth"]);
  });

  it("契約の更新は変更が1つも無ければ、支払い方法は適用開始日とセットで要る", () => {
    const base = { subscriptionId: 3, expectedName: "X" };
    assert.ok(normalizeProposal("update_subscription", base)!.missing.length > 0);
    assert.deepEqual(normalizeProposal("update_subscription", { ...base, paymentMethodName: "新カード" })!.missing, ["paymentMethodEffectiveFrom"]);
    assert.deepEqual(normalizeProposal("update_subscription", { ...base, memo: "m" })!.missing, []);
  });

  it("解約の記録は手続き完了なら最終日が要る", () => {
    const base = { subscriptionId: 3, expectedName: "X", stage: "procedure_completed" };
    assert.deepEqual(normalizeProposal("record_subscription_cancellation", base)!.missing, ["usableUntil"]);
  });
});

describe("1通に複数の明細がある家計簿の登録（#1882）", () => {
  const wire = (args: Record<string, unknown>, edits: unknown = {}) => {
    const built = buildToolArgs("import_payment", applyEdits("import_payment", normalizeProposal("import_payment", args)!.values, edits));
    assert.ok(built.ok);
    return { saved: built.args, sent: wireArgsFor("import_payment", built.args) };
  };

  it("同じメールでも、明細ごとに違うキーで送る", () => {
    const a = wire({ ...payment, amount: 500, line: 1 }).sent;
    const b = wire({ ...payment, amount: 2000, line: 1 }).sent;
    const sameAmount = wire({ ...payment, amount: 500, line: 2 }).sent;
    assert.deepEqual([a.lineKey, b.lineKey, sameAmount.lineKey], ["JPY:500:1", "JPY:2000:1", "JPY:500:2"]);
    assert.equal(a.gmailMessageId, b.gmailMessageId);
    assert.equal("line" in a, false);
  });

  it("品目名の言い回しが変わっても同じキー、カードで直した金額はキーにも効く", () => {
    assert.equal(wire({ ...payment, name: "別の言い方", line: 1 }).sent.lineKey, wire({ ...payment, line: 1 }).sent.lineKey);
    assert.equal(wire({ ...payment, line: 1 }, { amount: "600" }).sent.lineKey, "JPY:600:1");
  });

  it("外貨は円換算の値ではなく元の金額をキーにする", () => {
    const usd = { ...payment, originalAmount: 9.99, originalCurrency: "usd", line: 1 };
    assert.equal(wire({ ...usd, amount: 1500 }).sent.lineKey, "USD:9.99:1");
    assert.equal(wire({ ...usd, amount: 1510 }).sent.lineKey, "USD:9.99:1");
  });

  it("結果不明からの再実行（保存した値から作り直す）でも同じキーになる", () => {
    const first = wire({ ...payment, amount: 500, line: 2 });
    assert.equal(first.saved.line, 2);
    assert.deepEqual(wire(JSON.parse(JSON.stringify(first.saved))).sent, first.sent);
  });

  it("line が無い・読めないときは従来どおりキーを送らない", () => {
    for (const line of [undefined, null, 0, 1.5, "x", 21]) {
      const { sent } = wire({ ...payment, line });
      assert.equal("lineKey" in sent || "line" in sent, false, String(line));
    }
  });

  it("カードには複数明細のときだけ、直せない項目として出す", () => {
    const lineField = (line?: number) => {
      const args = { values: normalizeProposal("import_payment", { ...payment, line })!.values, summary: "", preview: null };
      return proposalView({ id: "p", tool: "import_payment", status: "pending", expiresAt: new Date(Date.now() + 60_000), outcome: null, args })!.fields.find((f) => f.key === "line");
    };
    assert.equal(lineField(), undefined);
    assert.equal(lineField(1)?.value, "この明細だけを登録");
    assert.equal(lineField(1)?.editable, false);
    assert.match(String(lineField(2)?.value), /2件目/);
  });

  it("重複は「登録していない」と伝える", () => {
    const row = { id: "p", tool: "import_payment", status: "done", expiresAt: new Date(0), outcome: "duplicate", args: null };
    assert.match(proposalView(row)!.message!, /登録していません/);
    assert.match(hermesNote([row]), /登録しませんでした/);
  });
});

describe("applyEdits", () => {
  it("対象を指す識別子は直せない", () => {
    const stored = normalizeProposal("delete_event", del)!.values;
    assert.deepEqual(applyEdits("delete_event", stored, { eventId: "other", title: "別" }), stored);
  });

  it("直した値は取り込まれ、検証し直される", () => {
    const stored = normalizeProposal("import_payment", { ...payment, amount: null })!.values;
    const edited = applyEdits("import_payment", stored, { amount: "4820" });
    assert.equal(buildToolArgs("import_payment", edited).ok, true);
    assert.equal(buildToolArgs("import_payment", applyEdits("import_payment", stored, { amount: "abc" })).ok, false);
  });
});

describe("重複防止と結果", () => {
  it("手段の無い4道具は自動で再試行しない", () => {
    for (const tool of ["add_subscription_price", "update_subscription", "record_subscription_cancellation", "create_issue"] as const) {
      assert.equal(RETRY_SAFE[tool], false, tool);
    }
    assert.equal(RETRY_SAFE.import_payment, true);
  });

  it("買い物リストの削除（#1607）は、消える項目を確認できたときだけ押せる。結果不明は再実行させない", () => {
    const values = normalizeProposal("delete_shopping_item", { itemId: "11111111-1111-4111-8111-111111111111" })!.values;
    const view = (preview: unknown, status = "pending") =>
      proposalView({ id: "p", tool: "delete_shopping_item", status, expiresAt: new Date(), outcome: null, args: { values, summary: "", preview, previewFailed: !preview } })!;
    const shown = view({ title: "牛乳", when: "買うもの", calendar: null });
    assert.equal(shown.canExecute, true);
    assert.equal(shown.danger, true);
    assert.deepEqual(shown.fields, []);
    assert.equal(view(null).canExecute, false);
    assert.equal(view(null, "unknown").canRetry, false);
  });

  it("表は10本で、冪等キーは提案idから作る", () => {
    assert.equal(HERMES_PROPOSAL_TOOLS.length, 10);
    assert.equal(idempotencyKeyFor("abc"), "morrow-hermes-abc");
  });

  it("結果の読み替え", () => {
    assert.equal(readHermesOutcome("import_payment", { status: "imported", receiptId: 7 }).targetId, "7");
    assert.equal(readHermesOutcome("import_payment", { status: "duplicate" }).kind, "duplicate");
    assert.equal(readHermesOutcome("import_payment", { status: "ignored" }).kind, "failed");
    assert.equal(readHermesOutcome("delete_event", { kind: "conflict", currentTitle: "x" }).kind, "failed");
    assert.equal(readHermesOutcome("delete_event", { ok: true }).code, "deleted");
    assert.equal(readHermesOutcome("create_subscription", { status: "duplicateCandidates" }).kind, "failed");
    assert.equal(readHermesOutcome("update_subscription", { status: "unchanged" }).code, "unchanged");
    assert.equal(readHermesOutcome("update_subscription", { applied: false }).kind, "failed");
  });

  it("削除前の確認の応答を読む（読めなければnull＝実行させない）", () => {
    assert.deepEqual(parseDeletePreview({ event: { title: "歯医者", date: "2026-11-09", startTime: "15:00", endTime: "16:00" } }), {
      title: "歯医者",
      when: "2026-11-09 15:00–16:00",
      calendar: null,
    });
    assert.equal(parseDeletePreview({ ok: false }), null);
    assert.equal(parseDeletePreview({}), null);
  });
});

describe("カードと伝言", () => {
  const row = (extra: object) => ({ id: "p1", tool: "delete_event", status: "pending", expiresAt: new Date(), outcome: null, args: null, ...extra });
  const args = (preview: unknown) => ({ values: normalizeProposal("delete_event", del)!.values, summary: "", preview, previewFailed: !preview });

  it("削除は実物の確認が取れたときだけ実行できる", () => {
    assert.equal(proposalView(row({ args: args(null) }))?.canExecute, false);
    assert.equal(proposalView(row({ args: args({ title: "歯医者", when: null, calendar: null }) }))?.canExecute, true);
  });

  it("確定した行は値を持たない", () => {
    const v = proposalView(row({ status: "done", outcome: "deleted" }))!;
    assert.deepEqual(v.fields, []);
    assert.equal(v.canExecute, false);
    assert.equal(v.message, "予定を削除しました。");
  });

  it("結果不明は、重複を止められる道具だけ再実行を出す", () => {
    assert.equal(proposalView(row({ status: "unknown", args: args(null) }))?.canRetry, true);
    const sub = { values: normalizeProposal("update_subscription", { subscriptionId: 1, expectedName: "X", memo: "m" })!.values, summary: "", preview: null, previewFailed: false };
    const v = proposalView(row({ tool: "update_subscription", status: "unknown", args: sub }))!;
    assert.equal(v.canRetry, false);
    assert.equal(v.canCancel, true);
  });

  it("Hermesへの伝言に値を入れない", () => {
    const note = hermesNote([
      { tool: "import_payment", status: "done", outcome: "imported" },
      { tool: "delete_event", status: "cancelled", outcome: null },
      { tool: "bogus", status: "done", outcome: null },
    ]);
    assert.equal(note, "（Morrow: 提案「家計簿への登録」を実行しました）\n（Morrow: 提案「予定の削除」を取り下げました）");
  });
});

describe("メールのアーカイブ（#1320）", () => {
  const event = (messageIds: unknown) =>
    parseProposalEvent("mcp_morrow_morrow_propose_action", { tool: "archive_mail", args: { messageIds }, summary: "片付けます" });

  it("AIDEの道具の表には入れない（MCPへは呼ばない）", () => {
    assert.ok(!(HERMES_PROPOSAL_TOOLS as readonly string[]).includes("archive_mail"));
  });

  it("メールIDを重複なしで読み、配列にもカンマ区切りにも同じ結果を返す", () => {
    assert.deepEqual(mailIdsOf(event(["a1", "sub~b2", "a1"])!.args.values), ["a1", "sub~b2"]);
    assert.deepEqual(mailIdsOf(buildArchive("a1,sub~b2")), ["a1", "sub~b2"]);
  });

  it("読めないidが1件でもあれば、一部だけを片付けず要確認にする", () => {
    for (const bad of [["a1", "../x"], ["a1", ".."], ["a1", 2], [], Array.from({ length: 21 }, (_, i) => `m${i}`)]) {
      const parsed = event(bad)!;
      assert.deepEqual(parsed.missing, ["messageIds"], JSON.stringify(bad));
    }
  });

  it("カードは対象を持ち、件名は保存せず、結果不明は再実行できる", () => {
    const args = { values: event(["a1"])!.args.values, summary: "" };
    const base = { id: "p3", tool: "archive_mail", expiresAt: new Date(Date.now() + 1000), outcome: null, args };
    const pending = proposalView({ ...base, status: "pending" })!;
    assert.deepEqual(pending.mails, [{ id: "a1", subject: null, from: null }]);
    assert.equal(pending.fields.length, 0);
    assert.equal(pending.danger, false);
    const unknown = proposalView({ ...base, status: "unknown", outcome: "unknown" })!;
    assert.equal(unknown.canRetry, true);
    assert.ok(unknown.message?.includes("メール画面"));
    const done = proposalView({ ...base, status: "done", outcome: "mailArchived", args: null })!;
    assert.equal(done.mails, null);
    assert.ok(done.message?.includes("最近のアーカイブ"));
  });

  function buildArchive(messageIds: string) {
    const built = buildToolArgs("archive_mail", { messageIds });
    assert.ok(built.ok);
    return built.args as Record<string, string>;
  }
});

describe("dryRunの固定（direct-call.ts）", () => {
  const source = readFileSync(new URL("../src/lib/mcp/direct-call.ts", import.meta.url), "utf8");

  it("確認用はdryRun: trueをリテラルで持ち、実行用はdryRunを断る", () => {
    const preview = source.slice(source.indexOf("export async function previewDeleteEvent"));
    assert.match(preview.slice(0, 500), /dryRun: true/);
    const exec = source.slice(source.indexOf("export async function callHermesWriteToolJson"), source.indexOf("export async function previewDeleteEvent"));
    assert.match(exec, /"dryRun" in args/);
  });

  it("許可リストは表の7本と一致する", () => {
    const list = source.slice(source.indexOf("HERMES_WRITE_TOOLS = ["), source.indexOf("] as const", source.indexOf("HERMES_WRITE_TOOLS = [")));
    for (const tool of HERMES_PROPOSAL_TOOLS) assert.ok(list.includes(`"${tool}"`), tool);
  });
});

describe("Issueの作成（#1281）", () => {
  const issue = { repo: "morrow", title: "件名", body: "## 要望\r\n\r\n一覧を消したい", labels: ["50.feature", "50.feature"] };

  it("本文の改行を残し、ラベルは配列で渡す", () => {
    const built = buildToolArgs("create_issue", normalizeProposal("create_issue", issue)!.values);
    assert.ok(built.ok);
    assert.deepEqual(built.args, { repo: "morrow", title: "件名", body: "## 要望\n\n一覧を消したい", labels: ["50.feature"] });
  });

  it("空欄の本文・ラベルは渡さない。ownerは外し、他のownerは要確認", () => {
    const stored = normalizeProposal("create_issue", issue)!.values;
    const built = buildToolArgs("create_issue", applyEdits("create_issue", stored, { repo: "guchi-apps/aide", body: "", labels: "" }));
    assert.ok(built.ok);
    assert.deepEqual(built.args, { repo: "aide", title: "件名" });
    assert.deepEqual(normalizeProposal("create_issue", { ...issue, repo: "other/morrow" })!.missing, ["repo"]);
    assert.equal(String(normalizeProposal("create_issue", { ...issue, title: "あ".repeat(300) })!.values.title).length, 200);
  });

  it("AIDEの応答を読み替える", () => {
    const url = "https://github.com/guchi-apps/morrow/issues/1290";
    assert.deepEqual(readHermesOutcome("create_issue", { ok: true, url, number: 1290, droppedLabels: [] }), {
      kind: "done",
      code: "issueCreated",
      targetId: url,
      reason: null,
    });
    assert.equal(readHermesOutcome("create_issue", { ok: true, url, droppedLabels: ["x"] }).code, "issueCreatedLabelsDropped");
    assert.equal(readHermesOutcome("create_issue", { ok: false, reason: "HTTP 403" }).reason, "HTTP 403");
    assert.equal(readHermesOutcome("create_issue", {}).kind, "failed");
    assert.equal(readHermesOutcome("create_issue", { ok: true, url: "https://example.com/x" }).targetId, null);
  });

  it("成功した行はリンクを出し、結果不明は再実行を出さない", () => {
    const base = { id: "p2", tool: "create_issue", expiresAt: new Date(), outcome: "issueCreated", args: null };
    const done = proposalView({ ...base, status: "done", targetId: "https://github.com/guchi-apps/morrow/issues/1290" })!;
    assert.equal(done.link?.url, "https://issuedeck.gucchii.com/issues/guchi-apps/morrow/1290");
    assert.equal(done.link?.label, "IssueDeckで guchi-apps/morrow #1290 を開く");
    assert.equal(done.message, "Issueを作成しました。");
    const unknown = proposalView({ ...base, status: "unknown", outcome: "unknown", args: { values: issue, summary: "" } })!;
    assert.equal(unknown.canRetry, false);
    assert.ok(unknown.message?.includes("GitHub"));
  });

  it("IssueDeckのリンクはguchi-appsのIssueのURLからだけ作る（#1312）", () => {
    assert.equal(issueLinkOf("https://github.com/guchi-apps/aide/issues/7")?.url, "https://issuedeck.gucchii.com/issues/guchi-apps/aide/7");
    for (const bad of [
      null,
      "",
      "https://github.com/other/aide/issues/7",
      "https://github.com/guchi-apps/aide/pull/7",
      "https://github.com/guchi-apps/aide/issues/0",
      "https://github.com/guchi-apps/aide/issues/7#x",
      "https://github.com/guchi-apps/../issues/7",
      "http://github.com/guchi-apps/aide/issues/7",
      "https://issuedeck.gucchii.com/issues/guchi-apps/aide/7",
    ]) {
      assert.equal(issueLinkOf(bad), null, String(bad));
    }
  });
});

describe("link_mail（#1388）", () => {
  const args = { messageId: "m-1", kind: "travel", targetId: "tr1", date: "2026-12-15" };
  const parse = (value: unknown) => parseProposalEvent("morrow_propose_action", { tool: "link_mail", args: value });
  const row = (stored: unknown, status = "pending") => ({ id: "p1", tool: "link_mail", status, expiresAt: new Date(0), outcome: null, targetId: "m-1", args: stored });

  it("予定・移動は日付が要り、タスクは要らない", () => {
    assert.deepEqual(parse(args)?.missing, []);
    assert.deepEqual(parse({ ...args, date: undefined })?.missing, ["date"]);
    assert.deepEqual(parse({ ...args, kind: "task", date: undefined })?.missing, []);
    assert.deepEqual(parse({ ...args, kind: "mail" })?.missing, ["kind"]);
  });

  it("読めないメールid・複数のメールは断る", () => {
    assert.deepEqual(parse({ ...args, messageId: "a b" })?.missing, ["messageId"]);
    assert.deepEqual(parse({ ...args, messageId: ["m-1", "m-2"] })?.missing, ["messageId"]);
  });

  it("メールの会話では、書かれていないメールidを会話のメールで埋める", () => {
    const filled = withSessionMail(parse({ ...args, messageId: undefined })!, "m-9");
    assert.equal(filled.args.values.messageId, "m-9");
    assert.deepEqual(filled.missing, []);
  });

  it("紐づけ先を確かめられないうちは押せない", () => {
    const proposal = parse(args)!;
    assert.equal(proposalView(row(proposal.args))?.canExecute, false);
    const view = proposalView(row({ ...proposal.args, linkTarget: { kind: "travel", title: "石巻駅 → 東京駅", dateText: "2026-12-15", time: "06:12" } }));
    assert.equal(view?.canExecute, true);
    assert.deepEqual(view?.mails?.map((m) => m.id), ["m-1"]);
    assert.ok(view?.fields.length === 0);
  });

  it("実行後はメールへのリンクを出す", () => {
    assert.equal(proposalView(row(null, "done"))?.link?.url, "/mail/m-1?back=/chat");
  });
});
