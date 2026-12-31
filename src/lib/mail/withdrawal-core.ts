import type { TaskFields } from "@/lib/mail/suggest-core";
import { flattenText } from "@/lib/mail/triage-core";

/**
 * 口座引き落としのお知らせメールの残高確認（#842）のうち、DB・ネットワークに触れない部分。`test/mail-withdrawal.test.ts` が固定する。
 *
 * メールのAI分析（#766）が本文から引き落とし額・日・口座名を読み取り（`withdrawal`）、AIDEの `get_balances`（Zaimの残高。巡回が止まっている間はマネーフォワード ME。aide#1203）と突き合わせる。
 * **足りると言い切れないときは `unknown` に倒す**（残高が古い・最終更新が分からない・口座が特定できない・取得できない）。
 * 残高・金額はMorrowのDB・ログに残さない（#732）。残高は引き落とし日までの他の引き落とし・入金を含まない。
 */

export type Withdrawal = { amount: number; date: string | null; account: string | null; payee: string | null };

/** 残高の最終更新がこれより古ければ判定しない。 */
export const BALANCE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const AMOUNT_MAX = 1_000_000_000;
const NAME_LIMIT = 40;

export const WITHDRAWAL_RULES: readonly string[] = [
  "withdrawal は、銀行口座からの引き落とし（クレジットカード代金・公共料金・保険料・ローン・サブスクなど）の事前のお知らせメールのときだけ入れる。それ以外のメールでは null",
  "withdrawal.amount は引き落とされる金額（円の整数）。本文に無い・分からないときは withdrawal ごと null",
  "withdrawal.date は引き落とし日（YYYY-MM-DD）。本文に無ければ null",
  "withdrawal.account は引き落とし先の銀行口座名（「三井住友銀行」など。本文にあるときだけ。カード名・請求元の名前は入れない）。無ければ null",
  "withdrawal.payee は請求元（カード会社・事業者名）。無ければ null",
];

export const WITHDRAWAL_EXAMPLE = { withdrawal: { amount: 84320, date: "2026-11-27", account: "三井住友銀行", payee: "◯◯カード" } };

function validDate(value: unknown): string | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value ? null : value;
}

function name(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const flat = flattenText(value, NAME_LIMIT);
  return flat === "" ? null : flat;
}

/** 外から来た値（Codexの返答・キャッシュ）を検証する。額が読めなければnull（推測で埋めない）。 */
export function normalizeWithdrawal(raw: unknown): Withdrawal | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const { amount, date, account, payee } = raw as Record<string, unknown>;
  const n = typeof amount === "string" ? Number(amount.replace(/[,，円\s]/g, "")) : amount;
  if (typeof n !== "number" || !Number.isFinite(n) || n <= 0 || n > AMOUNT_MAX) return null;
  return { amount: Math.round(n), date: validDate(date), account: name(account), payee: name(payee) };
}

/** 分析の返答から `withdrawal` を読む。無い・壊れていればnull（分析全体は落とさない）。 */
export function parseWithdrawalReply(answer: string): Withdrawal | null {
  const start = answer.indexOf("{");
  const end = answer.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  try {
    const raw = JSON.parse(answer.slice(start, end + 1)) as unknown;
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
    return normalizeWithdrawal((raw as Record<string, unknown>).withdrawal);
  } catch {
    return null;
  }
}

/** `source` は取得元がマネーフォワード MEの行だけに付く（無ければZaim）。 */
export type BalanceAccount = { name: string; amount: number; lastUpdatedAt: string | null; source?: "moneyforward" };

/**
 * `get_balances` の応答から口座一覧を読む。`empty: true`（一度も巡回していない）・形が違うときはnull。
 * MEの負債の行（`kind: "liability"`）は引き落とし口座ではないので、照合にも選択肢にも入れない（#1896。`kind` の無いZaimの行は残す）。
 */
export function parseBalances(json: Record<string, unknown>): BalanceAccount[] | null {
  if (json.empty === true || !Array.isArray(json.balances)) return null;
  const accounts: BalanceAccount[] = [];
  const from = json.source === "moneyforward" ? ({ source: "moneyforward" } as const) : {};
  for (const item of json.balances) {
    if (typeof item !== "object" || item === null) continue;
    const { name: n, amount, lastUpdatedAt, kind } = item as Record<string, unknown>;
    if (kind === "liability") continue;
    if (typeof n !== "string" || typeof amount !== "number" || !Number.isFinite(amount)) continue;
    accounts.push({ name: n, amount, lastUpdatedAt: typeof lastUpdatedAt === "string" ? lastUpdatedAt : null, ...from });
  }
  return accounts;
}

function normalizeName(value: string): string {
  return value.normalize("NFKC").replace(/[\s　]/g, "").toLowerCase();
}

/** 口座名の手掛かりに合う口座。ちょうど1件のときだけ返す（複数・0件は推測で選ばない）。 */
export function matchAccount(accounts: readonly BalanceAccount[], hint: string): { account: BalanceAccount } | { candidates: string[] } {
  const h = normalizeName(hint);
  if (h.length < 2) return { candidates: [] };
  const hits = accounts.filter((a) => {
    const n = normalizeName(a.name);
    return n.length >= 2 && (n.includes(h) || h.includes(n));
  });
  if (hits.length === 1) return { account: hits[0] };
  return { candidates: hits.map((a) => a.name) };
}

export type BalanceKnown = { status: "enough" | "short"; amount: number; date: string | null; payee: string | null; account: string; balance: number; after: number; shortBy: number; asOf: string };
export type BalanceCheck =
  | BalanceKnown
  | { status: "unknown"; amount: number; date: string | null; payee: string | null; account: string | null; reason: string; choices?: string[] };

/** 引き落とし額と残高を突き合わせる。`accounts` がnullなら取得できなかった（または未巡回）。 */
export function evaluateWithdrawal(w: Withdrawal, accounts: readonly BalanceAccount[] | null, now: Date): BalanceCheck {
  const base = { amount: w.amount, date: w.date, payee: w.payee };
  // 口座を決められない理由のときだけ、残高の一覧から選べるよう口座名を添える（#909）
  const choices = accounts && accounts.length > 0 ? accounts.map((a) => a.name) : undefined;
  const unknown = (reason: string, account: string | null = w.account, pick = false): BalanceCheck => ({ status: "unknown", ...base, account, reason, ...(pick && choices ? { choices } : {}) });
  if (!accounts) return unknown("残高を取得できませんでした。AIDEとの接続を確かめてください。");
  if (!w.account) return unknown("メールに引き落とし口座の名前が見当たりませんでした。口座を選ぶと残高を確認できます。", null, true);
  const matched = matchAccount(accounts, w.account);
  if (!("account" in matched)) {
    return unknown(
      matched.candidates.length === 0
        ? `「${w.account}」に合う口座が残高の一覧にありません。`
        : `「${w.account}」に合う口座が複数あり、決められません（${matched.candidates.join("・")}）。`,
      w.account,
      true,
    );
  }
  const { account } = matched;
  if (!account.lastUpdatedAt) return unknown(`「${account.name}」は残高の最終更新が分からないため、判定しません。`, account.name);
  const updated = Date.parse(account.lastUpdatedAt);
  if (Number.isNaN(updated)) return unknown(`「${account.name}」の最終更新を読めませんでした。`, account.name);
  if (now.getTime() - updated > BALANCE_MAX_AGE_MS) {
    const fix = account.source === "moneyforward" ? "マネーフォワード MEの取得状況を確かめてください。" : "Zaimの連携を更新してください。";
    return unknown(`「${account.name}」の残高が古い（${account.lastUpdatedAt.slice(0, 16).replace("T", " ")}時点）ため、判定しません。${fix}`, account.name);
  }
  const after = account.amount - w.amount;
  return {
    status: after >= 0 ? "enough" : "short",
    ...base,
    account: account.name,
    balance: account.amount,
    after,
    shortBy: Math.max(0, -after),
    asOf: account.lastUpdatedAt,
  };
}

/**
 * 利用者が選んだ口座名を引き落としの口座として使う（#909）。選べるのは残高の一覧にある名前だけで、
 * 一覧に無い値（外から来た値）は無視してメールの読み取りのままにする。
 */
export function withPickedAccount(w: Withdrawal, accounts: readonly BalanceAccount[] | null, picked: unknown): Withdrawal {
  if (typeof picked !== "string" || !accounts?.some((a) => a.name === picked)) return w;
  return { ...w, account: picked };
}

/** 不足のときに「タスクにする」へ渡す値。期限は引き落とし日の前日（日付が無ければ無し）。 */
export function shortageTask(check: BalanceKnown): TaskFields {
  const yen = (n: number) => `¥${n.toLocaleString("ja-JP")}`;
  let due: string | null = null;
  if (check.date) {
    const d = new Date(`${check.date}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - 1);
    due = d.toISOString().slice(0, 10);
  }
  const who = check.payee ?? "引き落とし";
  return {
    title: `${check.account}へ${yen(check.shortBy)}入金する（${who}の引き落とし）`,
    due,
    dueTime: null,
    planned: null,
    plannedTime: null,
    memo: `${check.date ?? "日付不明"}に${yen(check.amount)}が引き落とされる予定。${check.asOf.slice(0, 16).replace("T", " ")}時点の残高は${yen(check.balance)}で、${yen(check.shortBy)}足りない。`,
  };
}

/**
 * メールの確定額で、Asset Managerのカード引き落とし見込みを上書きする（#910）のうち、DB・ネットワークに触れない部分。
 * 読み取りは `list_card_withdrawals`、書き込みは `confirm_card_withdrawal`（契約は `docs/external-tool-contracts.md`）。
 * 見込み・確定額はMorrowのDB・ログに残さない（#732）。
 */

export type CardWithdrawalItem = {
  cardId: number;
  cardName: string;
  bankName: string | null;
  paymentDate: string;
  /**
   * 請求額。応答の `billedAmountJpy`、無ければ（Asset Managerが#1653より前）`amountJpy`。
   * #1653以降の `amountJpy` は引き落とし済みを引いた残りなので、メールの額とは比べない（#1204）。
   */
  billedAmountJpy: number;
  estimatedAmountJpy: number | null;
  source: "estimate" | "confirmed";
  confirmationSourceKey: string | null;
};

/** `list_card_withdrawals` の応答から引き落とし予定を読む。形が違う・`status` が ok でなければnull。 */
export function parseCardWithdrawals(json: Record<string, unknown>): CardWithdrawalItem[] | null {
  if (json.status !== "ok" || !Array.isArray(json.withdrawals)) return null;
  const items: CardWithdrawalItem[] = [];
  for (const raw of json.withdrawals) {
    if (typeof raw !== "object" || raw === null) continue;
    const r = raw as Record<string, unknown>;
    if (typeof r.cardId !== "number" || !Number.isInteger(r.cardId) || typeof r.cardName !== "string") continue;
    if (validDate(r.paymentDate) === null || typeof r.amountJpy !== "number" || !Number.isFinite(r.amountJpy)) continue;
    const confirmation = typeof r.confirmation === "object" && r.confirmation !== null ? (r.confirmation as Record<string, unknown>) : null;
    items.push({
      cardId: r.cardId,
      cardName: r.cardName,
      bankName: typeof r.bankName === "string" ? r.bankName : null,
      paymentDate: r.paymentDate as string,
      billedAmountJpy: typeof r.billedAmountJpy === "number" && Number.isFinite(r.billedAmountJpy) ? r.billedAmountJpy : r.amountJpy,
      estimatedAmountJpy: typeof r.estimatedAmountJpy === "number" && Number.isFinite(r.estimatedAmountJpy) ? r.estimatedAmountJpy : null,
      source: r.source === "confirmed" ? "confirmed" : "estimate",
      confirmationSourceKey: confirmation && typeof confirmation.sourceKey === "string" ? confirmation.sourceKey : null,
    });
  }
  return items;
}

/** 冪等キー。メールごとに1つ（同じメールの再送は何も変えない）。 */
export const cardConfirmSourceKey = (messageId: string) => `morrow-mail:${messageId}`.slice(0, 191);

/**
 * どの会社にも付く語（「カード」「銀行」・会社の種類）は名前の手掛かりにしない（「楽天カード」と「三井住友カード」を同じとみなさないため）。
 * 記号・空白も落とす（「楽天カード株式会社」→「楽天」。#1196）。
 */
const distinctive = (value: string) =>
  normalizeName(value)
    .replace(/カード|銀行|card|bank|株式会社|有限会社|\(株\)|㈱/g, "")
    .replace(/[\s\p{P}\p{S}]/gu, "");

/**
 * 名前が同じ相手を指していそうか。固有の部分が3文字続けて一致するか、片方の固有の部分（2文字以上）がもう片方に丸ごと含まれるとき。
 * 後者が無いと、固有の部分が2文字のカード（「楽天カード」→「楽天」）がメールの請求元（「楽天カード株式会社」）と合わない（#1196）。
 */
export function sharesRun(a: string, b: string, size = 3): boolean {
  const x = distinctive(a);
  const y = distinctive(b);
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  if (short.length >= 2 && long.includes(short)) return true;
  if (x.length < size || y.length < size) return false;
  for (let i = 0; i + size <= x.length; i++) if (y.includes(x.slice(i, i + size))) return true;
  return false;
}

/** カードが1枚に決まらないときの候補（#1538）。`confirmed` は別のメールの確定額が入っている（選ぶと置き換わる）。 */
export type CardChoice = { cardId: number; cardName: string; billedAmountJpy: number; confirmed: boolean };

export type CardCheck =
  | { status: "mismatch"; cardId: number; cardName: string; paymentDate: string; displayedAmount: number; mailAmount: number; source: "estimate" | "confirmed" }
  | { status: "confirmed"; cardName: string; paymentDate: string; amount: number }
  | { status: "match"; cardId: number; cardName: string; paymentDate: string; amount: number }
  | { status: "choose"; paymentDate: string; mailAmount: number; choices: CardChoice[] }
  | { status: "none"; reason: string }
  | { status: "unknown"; reason: string };

/** 登録できる状態（カードが1枚で、まだこのメールの額で登録していない）。 */
export type CardTarget = Extract<CardCheck, { status: "mismatch" | "match" }>;

function targetOf(cardId: number, cardName: string, paymentDate: string, billed: number, mailAmount: number, source: "estimate" | "confirmed"): CardTarget {
  return billed === mailAmount
    ? { status: "match", cardId, cardName, paymentDate, amount: billed }
    : { status: "mismatch", cardId, cardName, paymentDate, displayedAmount: billed, mailAmount, source };
}

/**
 * メールの引き落とし（日付と額）を、同じ日の引き落とし予定と突き合わせる。
 * 請求元の名前が合うカードがあればそれだけを対象にし（引き落とし口座が同じだけの別会社のカードは外す）、
 * 無ければ引き落とし口座の名前で絞る。1枚に決まらなければ `choose` で利用者に選ばせる（#1538。推測では選ばない）。
 * ただし請求元があるのに名前の合うカードが無く、口座では複数になるときは候補を出さない（カード以外の引き落としに出さない）。
 * このメールで登録済みのカードがあれば、絞り込みに関係なくそれを返す。
 * 引き落とし日が無ければnull（突き合わせない）。取得できなかった回は `unknown`。
 */
export function evaluateCardWithdrawal(w: Withdrawal, items: readonly CardWithdrawalItem[] | null, messageId: string): CardCheck | null {
  if (!w.date) return null;
  if (!items) return { status: "unknown", reason: "Asset Managerのカード引き落とし見込みを取得できませんでした。" };
  const sameDay = items.filter((i) => i.paymentDate === w.date);
  if (sameDay.length === 0) return { status: "none", reason: `${w.date}のカード引き落とし見込みはAsset Managerにありません（カード以外の引き落としなら対象外です）。` };
  const key = cardConfirmSourceKey(messageId);
  const mine = sameDay.find((i) => i.source === "confirmed" && i.confirmationSourceKey === key);
  let pool = mine ? [mine] : w.payee ? sameDay.filter((i) => sharesRun(w.payee!, i.cardName)) : [];
  const byPayee = pool.length > 0;
  if (!byPayee) {
    const byAccount = w.account ? sameDay.filter((i) => i.bankName && sharesRun(w.account!, i.bankName, 2)) : [];
    pool = byAccount.length > 0 ? byAccount : w.payee || w.account ? [] : sameDay;
  }
  if (pool.length === 0 || (!byPayee && w.payee && pool.length > 1)) {
    return { status: "none", reason: `${w.date}の見込みはありますが、請求元・口座の名前が合うカードがありません。` };
  }
  if (pool.length > 1) {
    const choices = pool.map((i) => ({ cardId: i.cardId, cardName: i.cardName, billedAmountJpy: i.billedAmountJpy, confirmed: i.source === "confirmed" }));
    return { status: "choose", paymentDate: w.date, mailAmount: w.amount, choices };
  }
  const item = pool[0];
  if (item === mine && item.billedAmountJpy === w.amount) {
    return { status: "confirmed", cardName: item.cardName, paymentDate: item.paymentDate, amount: item.billedAmountJpy };
  }
  return targetOf(item.cardId, item.cardName, item.paymentDate, item.billedAmountJpy, w.amount, item.source);
}

/**
 * 登録するカードを決める（#1538）。画面が送る `cardId` は**サーバーが見込みを読み直して作った候補の中から選ぶ指定**で、
 * 候補に無いid・指定の無い `choose` はnull。1枚に決まっているときの指定は省ける。
 */
export function pickCardTarget(check: CardCheck | null, cardId: number | null): CardTarget | null {
  if (check?.status === "choose") {
    const choice = check.choices.find((c) => c.cardId === cardId);
    return choice ? targetOf(choice.cardId, choice.cardName, check.paymentDate, choice.billedAmountJpy, check.mailAmount, choice.confirmed ? "confirmed" : "estimate") : null;
  }
  if (check?.status !== "match" && check?.status !== "mismatch") return null;
  return cardId === null || cardId === check.cardId ? check : null;
}

/** `confirm_card_withdrawal` へ渡す引数（`test/external-tool-contracts.test.ts` が入力の範囲内であることを固定する）。 */
export function cardConfirmArgs(check: CardTarget, messageId: string): Record<string, unknown> {
  return {
    cardId: check.cardId,
    paymentDate: check.paymentDate,
    amount: check.status === "mismatch" ? check.mailAmount : check.amount,
    sourceKey: cardConfirmSourceKey(messageId),
    note: "メールの確定額（Morrowから登録）",
  };
}
