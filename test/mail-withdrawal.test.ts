import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { buildAnalyzePrompt, parseAnalyzeReply } from "@/lib/mail/analyze-core";
import {
  cardConfirmArgs,
  cardConfirmSourceKey,
  evaluateCardWithdrawal,
  evaluateWithdrawal,
  matchAccount,
  normalizeWithdrawal,
  parseBalances,
  parseCardWithdrawals,
  pickCardTarget,
  parseWithdrawalReply,
  sharesRun,
  shortageTask,
  withPickedAccount,
  type BalanceAccount,
  type BalanceKnown,
} from "@/lib/mail/withdrawal-core";

/** 口座引き落としの残高確認（#842）のうち、DB・ネットワークに触れない部分。 */

const NOW = new Date("2026-11-08T12:00:00+09:00");
const accounts: BalanceAccount[] = [
  { name: "三井住友銀行", amount: 128486, lastUpdatedAt: "2026-11-08T10:30:12+09:00" },
  { name: "三井住友カード VISA", amount: -184761, lastUpdatedAt: null },
  { name: "楽天銀行", amount: 500, lastUpdatedAt: "2026-11-05T10:00:00+09:00" },
  { name: "財布", amount: 1000, lastUpdatedAt: null },
];
const w = (over: Record<string, unknown> = {}) => normalizeWithdrawal({ amount: 84320, date: "2026-11-27", account: "三井住友銀行", payee: "◯◯カード", ...over })!;

describe("normalizeWithdrawal / parseWithdrawalReply", () => {
  it("額が読めなければnull（推測で埋めない）", () => {
    assert.equal(normalizeWithdrawal({ amount: 0 }), null);
    assert.equal(normalizeWithdrawal({ amount: "不明" }), null);
    assert.equal(normalizeWithdrawal(null), null);
    assert.equal(normalizeWithdrawal([]), null);
  });
  it("カンマ・円付きの文字列も読み、日付は実在するものだけ", () => {
    assert.equal(normalizeWithdrawal({ amount: "84,320円" })?.amount, 84320);
    assert.equal(normalizeWithdrawal({ amount: 1, date: "2026-02-30" })?.date, null);
    assert.equal(normalizeWithdrawal({ amount: 1, date: "2026-11-27" })?.date, "2026-11-27");
  });
  it("返答に withdrawal が無い・null なら null", () => {
    assert.equal(parseWithdrawalReply('{"summary":"x"}'), null);
    assert.equal(parseWithdrawalReply('{"withdrawal":null}'), null);
    assert.equal(parseWithdrawalReply("not json"), null);
    assert.equal(parseWithdrawalReply('前置き {"withdrawal":{"amount":500,"account":"楽天銀行"}}')?.account, "楽天銀行");
  });
});

describe("分析への組み込み", () => {
  it("プロンプトに引き落としの決まりごとと出力例を含む", () => {
    const prompt = buildAnalyzePrompt({ from: "a", subject: "b", body: "c", receivedDate: null, today: "2026-11-08" });
    assert.match(prompt, /引き落としの読み取り/);
    assert.match(prompt, /"withdrawal":\{/);
  });
  it("withdrawal の有無にかかわらず要約が読めれば分析は成り立つ", () => {
    const base = { summary: "要約", points: [], recommended: null, suggestions: [] };
    assert.equal(parseAnalyzeReply(JSON.stringify(base))?.withdrawal, null);
    assert.equal(parseAnalyzeReply(JSON.stringify({ ...base, withdrawal: { amount: 100 } }))?.withdrawal?.amount, 100);
  });
});

describe("parseBalances", () => {
  it("empty:true・形違いはnull", () => {
    assert.equal(parseBalances({ empty: true, balances: [] }), null);
    assert.equal(parseBalances({}), null);
  });
  it("壊れた行は落とし、lastUpdatedAt が無ければnull", () => {
    const list = parseBalances({ balances: [{ name: "A", amount: 1, lastUpdatedAt: "x" }, { name: "B", amount: 2, lastUpdatedAt: null }, { name: 3 }, null] });
    assert.deepEqual(list, [{ name: "A", amount: 1, lastUpdatedAt: "x" }, { name: "B", amount: 2, lastUpdatedAt: null }]);
  });
});

describe("取得元がマネーフォワード MEのとき（#1896）", () => {
  const response = (lastUpdatedAt: string) => ({
    source: "moneyforward",
    empty: false,
    balances: [
      { account: "架空銀行", name: "架空銀行 普通", amount: 5000, kind: "deposit", lastUpdatedAt },
      { account: "架空銀行", name: "架空銀行 ローン", amount: -30000, kind: "liability", lastUpdatedAt },
    ],
  });
  const withdrawal = w({ account: "架空銀行", amount: 1000 });

  it("負債の行は照合にも選択肢にも入れない", () => {
    const list = parseBalances(response("2026-11-08T10:00:00+09:00"));
    assert.deepEqual(list?.map((a) => a.name), ["架空銀行 普通"]);
    assert.equal(evaluateWithdrawal(withdrawal, list, NOW).status, "enough");
    const pick = evaluateWithdrawal(w({ account: null }), list, NOW);
    assert.deepEqual(pick.status === "unknown" && pick.choices, ["架空銀行 普通"]);
  });
  it("残高が古いときの文言は取得元に合わせる", () => {
    const old = "2026-11-05T10:00:00+09:00";
    const me = evaluateWithdrawal(withdrawal, parseBalances(response(old)), NOW);
    assert.match((me.status === "unknown" && me.reason) || "", /マネーフォワード ME/);
    assert.doesNotMatch((me.status === "unknown" && me.reason) || "", /Zaim/);
    const zaim = evaluateWithdrawal(withdrawal, parseBalances({ source: "zaim", balances: [{ name: "架空銀行", amount: 5000, lastUpdatedAt: old }] }), NOW);
    assert.match((zaim.status === "unknown" && zaim.reason) || "", /Zaimの連携を更新/);
  });
});

describe("matchAccount", () => {
  it("ちょうど1件だけ採る", () => {
    const hit = matchAccount(accounts, "三井住友銀行");
    assert.ok("account" in hit);
    assert.equal(hit.account.name, "三井住友銀行");
  });
  it("空白・全角半角の違いは吸収する", () => {
    assert.ok("account" in matchAccount(accounts, "三井住友 銀行"));
  });
  it("複数に合う・合わないときは選ばない", () => {
    const many = matchAccount([...accounts, { name: "三井住友銀行 別口座", amount: 1, lastUpdatedAt: null }], "三井住友銀行");
    assert.ok("candidates" in many && many.candidates.length === 2);
    assert.deepEqual(matchAccount(accounts, "ゆうちょ銀行"), { candidates: [] });
    assert.deepEqual(matchAccount(accounts, "銀"), { candidates: [] });
  });
});

describe("evaluateWithdrawal", () => {
  it("足りる／足りない", () => {
    const ok = evaluateWithdrawal(w(), accounts, NOW);
    assert.equal(ok.status, "enough");
    assert.equal((ok as BalanceKnown).after, 44166);
    const ng = evaluateWithdrawal(w({ amount: 200000 }), accounts, NOW) as BalanceKnown;
    assert.equal(ng.status, "short");
    assert.equal(ng.shortBy, 71514);
  });
  it("ちょうど同額は足りる", () => {
    assert.equal(evaluateWithdrawal(w({ amount: 128486 }), accounts, NOW).status, "enough");
  });
  it("口座名が無い・取得できない・見つからない・複数は unknown", () => {
    assert.equal(evaluateWithdrawal(w({ account: null }), accounts, NOW).status, "unknown");
    assert.equal(evaluateWithdrawal(w(), null, NOW).status, "unknown");
    assert.equal(evaluateWithdrawal(w({ account: "ゆうちょ銀行" }), accounts, NOW).status, "unknown");
  });
  it("口座名が無いときは残高の一覧から選べ、選ぶと判定できる（#909）", () => {
    const check = evaluateWithdrawal(w({ account: null }), accounts, NOW);
    assert.equal(check.status, "unknown");
    const choices = check.status === "unknown" ? check.choices : undefined;
    assert.deepEqual(choices, accounts.map((a) => a.name));
    // 取得できなかったときは選ばせない
    const noData = evaluateWithdrawal(w({ account: null }), null, NOW);
    assert.equal(noData.status === "unknown" && noData.choices, undefined);
    const picked = withPickedAccount(w({ account: null }), accounts, accounts[0].name);
    assert.equal(picked.account, accounts[0].name);
    assert.notEqual(evaluateWithdrawal(picked, accounts, NOW).status, "unknown");
    // 一覧に無い値は無視する
    assert.equal(withPickedAccount(w({ account: null }), accounts, "どこかの口座").account, null);
    assert.equal(withPickedAccount(w({ account: null }), accounts, 123).account, null);
  });
  it("最終更新が無い・24時間超は足りるとも言わない", () => {
    const none = evaluateWithdrawal(w({ account: "財布" }), accounts, NOW);
    assert.equal(none.status, "unknown");
    const stale = evaluateWithdrawal(w({ account: "楽天銀行", amount: 1 }), accounts, NOW);
    assert.equal(stale.status, "unknown");
    assert.match((stale as { reason: string }).reason, /古い/);
  });
});

describe("shortageTask", () => {
  it("期限は引き落とし日の前日、日付が無ければ無し", () => {
    const ng = evaluateWithdrawal(w({ amount: 200000 }), accounts, NOW) as BalanceKnown;
    const task = shortageTask(ng);
    assert.equal(task.due, "2026-11-26");
    assert.match(task.title, /¥71,514/);
    assert.equal(shortageTask({ ...ng, date: null }).due, null);
  });
});

describe("カード引き落とし見込みとの突き合わせ（#910）", () => {
  // asset-manager#1446 の応答（loadCardWithdrawalReport）の形。2026-11-15に guchi-apps/asset-manager の route.ts・service から写した
  const report = {
    status: "ok",
    asOf: "2026-11-15",
    horizonDays: 30,
    cards: [],
    withdrawals: [
      { cardId: 3, cardName: "三井住友ゴールドVISA", bankId: 1, bankName: "三井住友銀行", closingDate: "2026-10-31", paymentDate: "2026-11-26", amountJpy: 193731, estimatedAmountJpy: 193731, source: "estimate", confirmation: null },
      { cardId: 4, cardName: "楽天カード", bankId: 2, bankName: "楽天銀行", closingDate: "2026-10-31", paymentDate: "2026-11-27", amountJpy: 5000, estimatedAmountJpy: 5000, source: "estimate", confirmation: null },
    ],
    unmatchedConfirmations: [],
  };
  const items = parseCardWithdrawals(report)!;
  const mail = (over: Record<string, unknown> = {}) => w({ amount: 184591, date: "2026-11-26", account: "三井住友銀行", payee: "三井住友カード", ...over });

  it("応答を読む。status が ok でない・形が違えばnull", () => {
    assert.equal(items.length, 2);
    assert.equal(items[0].source, "estimate");
    assert.equal(parseCardWithdrawals({ status: "error" }), null);
    assert.equal(parseCardWithdrawals({ status: "ok" }), null);
  });
  it("同じ日・同じカードで額が違えば食い違い", () => {
    assert.deepEqual(evaluateCardWithdrawal(mail(), items, "m1"), {
      status: "mismatch", cardId: 3, cardName: "三井住友ゴールドVISA", paymentDate: "2026-11-26", displayedAmount: 193731, mailAmount: 184591, source: "estimate",
    });
  });
  it("額が同じなら一致、日が違えば当てない（理由付きの none）、日付が無ければnull", () => {
    assert.equal(evaluateCardWithdrawal(mail({ amount: 193731 }), items, "m1")?.status, "match");
    assert.equal(evaluateCardWithdrawal(mail({ date: "2026-12-26" }), items, "m1")?.status, "none");
    assert.equal(evaluateCardWithdrawal(mail({ date: null }), items, "m1"), null);
  });
  it("請求元・口座のどちらにも合わなければ別のカードとして当てない", () => {
    assert.equal(evaluateCardWithdrawal(mail({ payee: "◯◯ペイ", account: "ゆうちょ銀行" }), items, "m1")?.status, "none");
  });
  const two = [...items, { ...items[0], cardId: 9, cardName: "三井住友プラチナ", billedAmountJpy: 20000 }];
  it("請求元の合うカードが複数なら、予定額を添えて選ばせる（#1538）", () => {
    assert.deepEqual(evaluateCardWithdrawal(mail(), two, "m1"), {
      status: "choose",
      paymentDate: "2026-11-26",
      mailAmount: 184591,
      choices: [
        { cardId: 3, cardName: "三井住友ゴールドVISA", billedAmountJpy: 193731, confirmed: false },
        { cardId: 9, cardName: "三井住友プラチナ", billedAmountJpy: 20000, confirmed: false },
      ],
    });
  });
  // 全カードが同じ口座から落ちる形。同じ日に別会社のカードがある
  const shared = [...two, { ...items[1], paymentDate: "2026-11-26", bankName: "三井住友銀行" }];
  const idsOf = (over: Record<string, unknown>) => {
    const check = evaluateCardWithdrawal(mail(over), shared, "m1");
    return check?.status === "choose" ? check.choices.map((c) => c.cardId) : check?.status;
  };
  it("口座が同じだけの別会社のカードは候補にしない（#1538）", () => {
    assert.deepEqual(idsOf({}), [3, 9]);
    // 請求元で1枚に決まれば、そのまま当てる
    assert.equal(idsOf({ payee: "楽天カード株式会社" }), "mismatch");
  });
  it("カード以外の請求元には、口座が合っても候補を出さない。請求元が無ければ口座の合うカードから選ぶ（#1538）", () => {
    assert.equal(idsOf({ payee: "◯◯生命" }), "none");
    assert.deepEqual(idsOf({ payee: null }), [3, 9, 4]);
  });
  it("別のメールで確定済みのカードには印を付け、このメールで登録済みなら選ばせない（#1538）", () => {
    const confirmed = (key: string) => two.map((i) => (i.cardId === 9 ? { ...i, billedAmountJpy: 184591, source: "confirmed" as const, confirmationSourceKey: key } : i));
    const other = evaluateCardWithdrawal(mail(), confirmed(cardConfirmSourceKey("m2")), "m1");
    assert.deepEqual(other?.status === "choose" ? other.choices.map((c) => c.confirmed) : null, [false, true]);
    assert.deepEqual(evaluateCardWithdrawal(mail(), confirmed(cardConfirmSourceKey("m1")), "m1"), { status: "confirmed", cardName: "三井住友プラチナ", paymentDate: "2026-11-26", amount: 184591 });
    // 請求元の名前で外れるカードに登録していても見失わない
    assert.equal(evaluateCardWithdrawal(mail({ payee: "◯◯生命", account: null }), confirmed(cardConfirmSourceKey("m1")), "m1")?.status, "confirmed");
  });
  it("登録するカードは候補の中からだけ選べる（#1538）", () => {
    const check = evaluateCardWithdrawal(mail(), two, "m1");
    assert.equal(pickCardTarget(check, null), null);
    assert.equal(pickCardTarget(check, 4), null);
    const target = pickCardTarget(check, 9);
    assert.deepEqual(target && cardConfirmArgs(target, "m1"), {
      cardId: 9, paymentDate: "2026-11-26", amount: 184591, sourceKey: cardConfirmSourceKey("m1"), note: "メールの確定額（Morrowから登録）",
    });
    const single = evaluateCardWithdrawal(mail(), items, "m1");
    assert.equal(pickCardTarget(single, null)?.cardId, 3);
    assert.equal(pickCardTarget(single, 9), null);
  });
  it("このメールの確定額が登録済みなら confirmed（二重に提案しない）", () => {
    const done = items.map((i) => (i.cardId === 3 ? { ...i, billedAmountJpy: 184591, source: "confirmed" as const, confirmationSourceKey: cardConfirmSourceKey("m1") } : i));
    assert.equal(evaluateCardWithdrawal(mail(), done, "m1")?.status, "confirmed");
    assert.equal(evaluateCardWithdrawal(mail(), done, "m2")?.status, "match");
  });
  it("実データの形: 全カードが同じ口座から落ち、口座の名前がメールに無くても請求元で1件に決まる（#963）", () => {
    // 2026-11-15にClaude CodeのAIDEコネクタから list_card_withdrawals {days:62} を呼んだ応答の一部（額・名前はそのまま）
    const real = parseCardWithdrawals({
      status: "ok",
      withdrawals: [
        { cardId: 3, cardName: "三井住友ゴールドカード VISA", bankId: 1, bankName: "VNEO 代表口座", paymentDate: "2026-11-26", amountJpy: 193731, estimatedAmountJpy: 193731, source: "estimate", confirmation: null },
        { cardId: 14, cardName: "楽天カード", bankId: 1, bankName: "VNEO 代表口座", paymentDate: "2026-11-27", amountJpy: 3654, estimatedAmountJpy: 3654, source: "estimate", confirmation: null },
      ],
    });
    const check = evaluateCardWithdrawal(mail({ account: null }), real, "m1");
    assert.equal(check?.status, "mismatch");
    assert.equal(check?.status === "mismatch" ? check.displayedAmount : 0, 193731);
    // 利用者が選んだ口座（VNEO）は残高の判定にだけ使い、カードの特定は変わらない
    assert.equal(evaluateCardWithdrawal(mail({ account: "VNEO 代表口座" }), real, "m1")?.status, "mismatch");
  });
  it("固有の部分が2文字のカードでも、請求元に丸ごと含まれれば当てる（#1196）", () => {
    // 2026-11-25にClaude CodeのAIDEコネクタから list_card_withdrawals {days:10} を呼んだ応答の一部（額・名前はそのまま）
    const real = parseCardWithdrawals({
      status: "ok",
      withdrawals: [
        { cardId: 3, cardName: "三井住友ゴールドカード VISA", bankId: 1, bankName: "VNEO 代表口座", paymentDate: "2026-11-26", amountJpy: 184591, estimatedAmountJpy: 200891, source: "confirmed", confirmation: { sourceKey: "morrow-mail:x" } },
        { cardId: 14, cardName: "楽天カード", bankId: 1, bankName: "VNEO 代表口座", paymentDate: "2026-11-27", amountJpy: 3654, estimatedAmountJpy: 3654, source: "estimate", confirmation: null },
      ],
    });
    // メールの分析が読んだ値（請求元は社名、口座はAsset Managerの口座名と違う）
    const rakuten = w({ amount: 3654, date: "2026-11-27", account: "ドコモＳＭＴＢネット銀行 Ｖポイント支店", payee: "楽天カード株式会社" });
    const check = evaluateCardWithdrawal(rakuten, real, "m1");
    assert.deepEqual(check, { status: "match", cardId: 14, cardName: "楽天カード", paymentDate: "2026-11-27", amount: 3654 });
    // 額が一致していても確定額として登録できる（推計のままを確定に変える）
    assert.deepEqual(check?.status === "match" ? cardConfirmArgs(check, "m1") : null, {
      cardId: 14, paymentDate: "2026-11-27", amount: 3654, sourceKey: cardConfirmSourceKey("m1"), note: "メールの確定額（Morrowから登録）",
    });
    assert.equal(evaluateCardWithdrawal({ ...rakuten, amount: 4000 }, real, "m1")?.status, "mismatch");
    // 別の会社の名前は当てない（「カード」「株式会社」だけでは一致にしない）
    assert.equal(evaluateCardWithdrawal({ ...rakuten, payee: "イオンカード株式会社" }, real, "m1")?.status, "none");
  });
  it("引き落とし済みで残りが0でも、請求額で比べる（#1204）", () => {
    // asset-manager#1653 の応答の形。amountJpy は残り、billedAmountJpy は請求額
    const paid = (over: Record<string, unknown>) =>
      parseCardWithdrawals({
        status: "ok",
        withdrawals: [{ cardId: 14, cardName: "楽天カード", bankName: "楽天銀行", paymentDate: "2026-11-27", amountJpy: 0, billedAmountJpy: 3654, paidAmountJpy: 3654, estimatedAmountJpy: 3654, source: "estimate", confirmation: null, ...over }],
      });
    const m = mail({ amount: 3654, date: "2026-11-27", account: "楽天銀行", payee: "楽天カード株式会社" });
    assert.deepEqual(evaluateCardWithdrawal(m, paid({}), "m1"), { status: "match", cardId: 14, cardName: "楽天カード", paymentDate: "2026-11-27", amount: 3654 });
    const done = paid({ source: "confirmed", confirmation: { sourceKey: cardConfirmSourceKey("m1") } });
    assert.deepEqual(evaluateCardWithdrawal(m, done, "m1"), { status: "confirmed", cardName: "楽天カード", paymentDate: "2026-11-27", amount: 3654 });
    const differs = evaluateCardWithdrawal({ ...m, amount: 4000 }, paid({}), "m1");
    assert.equal(differs?.status === "mismatch" ? differs.displayedAmount : null, 3654);
  });
  it("billedAmountJpy が無い応答（#1653より前）は amountJpy を請求額とする", () => {
    assert.equal(items[0].billedAmountJpy, 193731);
  });
  it("名前の照合: 社名の語・記号を除いた固有の部分で比べる", () => {
    assert.equal(sharesRun("楽天カード株式会社", "楽天カード"), true);
    assert.equal(sharesRun("三井住友カード", "三井住友ゴールドカード VISA"), true);
    assert.equal(sharesRun("株式会社ジェーシービー", "楽天カード"), false);
    assert.equal(sharesRun("◯◯ペイ", "楽天カード"), false);
  });
  it("取得できなかった回は unknown（一致と混ぜない）。引き落とし日が無ければ何も出さない", () => {
    assert.equal(evaluateCardWithdrawal(mail(), null, "m1")?.status, "unknown");
    assert.equal(evaluateCardWithdrawal(mail({ date: null }), null, "m1"), null);
  });
});
