import { callCardWithdrawalWriteToolJson, callToolJson, connectedServerFor, McpCallError } from "@/lib/mcp/direct-call";
import { markMailHandled } from "@/lib/pending/dismissal";

import {
  cardConfirmArgs,
  evaluateCardWithdrawal,
  evaluateWithdrawal,
  parseBalances,
  parseCardWithdrawals,
  pickCardTarget,
  withPickedAccount,
  type BalanceAccount,
  type BalanceCheck,
  type CardCheck,
  type CardWithdrawalItem,
  type Withdrawal,
} from "@/lib/mail/withdrawal-core";

/**
 * 引き落とし前の残高確認（#842）。**サーバー専用。** AIDEの `get_balances`（読み取りだけ）を毎回引いて判定する。
 * 結果は保存もキャッシュもしない（残高が古い判定を30分の分析の記憶に閉じ込めないため。レビュー指摘）。
 * 取得できなかった回は例外にせず `unknown` で返す（「足りる」と混ぜない。#214）。
 */
export async function checkWithdrawal(userId: string, withdrawal: Withdrawal, now = new Date(), pickedAccount?: string): Promise<BalanceCheck> {
  let accounts: BalanceAccount[] | null = null;
  try {
    const server = await connectedServerFor(userId, "aide");
    if (server) accounts = parseBalances(await callToolJson(server, "get_balances"));
  } catch (error) {
    console.error("[aide-bot] 残高の取得に失敗した", error instanceof Error ? error.message : error);
  }
  return evaluateWithdrawal(withPickedAccount(withdrawal, accounts, pickedAccount), accounts, now);
}

/** 今後の引き落とし予定を読む日数（Asset Managerの上限）。 */
const CARD_HORIZON_DAYS = 62;

async function loadCardItems(userId: string): Promise<CardWithdrawalItem[] | null> {
  try {
    const server = await connectedServerFor(userId, "aide");
    if (server) return parseCardWithdrawals(await callToolJson(server, "list_card_withdrawals", { days: CARD_HORIZON_DAYS }));
  } catch (error) {
    console.error("[aide-bot] カード引き落とし見込みの取得に失敗した", error instanceof Error ? error.message : error);
  }
  return null;
}

/**
 * メールの確定額とAsset Managerのカード引き落とし見込みの突き合わせ（#910）。読み取りだけ・保存しない。
 * 引き落とし日が読めていなければnull、同じ日の予定に当たらない・決められないときは `none`。取得できなかった回は `unknown`（「一致」と混ぜない。#214）。
 */
export async function checkCardWithdrawal(userId: string, withdrawal: Withdrawal, messageId: string): Promise<CardCheck | null> {
  if (!withdrawal.date) return null;
  return evaluateCardWithdrawal(withdrawal, await loadCardItems(userId), messageId);
}

export type CardConfirmOutcome =
  | { ok: true; result: "replaced" | "unchanged" | "created"; previousAmount: number | null; card: CardCheck }
  | { ok: false; message: string };

/**
 * メールの確定額で見込みを上書きする（#910）。**承認後にサーバーが値を決め直す**（画面から額・日は受け取らない）:
 * 額・日はメールの分析（サーバーの記憶）、カードは見込みの読み直しで1件に決まったもの。
 * 決まらないときだけ、画面の `cardId` を読み直した候補の中の指定として受ける（#1538。`pickCardTarget()`）。
 * 額が見込みと一致していても書ける（推計のままを確定に変える。#1196）。このメールで登録済みなら書かない。
 * 冪等キーは `cardConfirmSourceKey()`（メールごと）。呼び出し側が先にメールの持ち主を照合する。
 */
export async function confirmCardWithdrawal(userId: string, withdrawal: Withdrawal, messageId: string, cardId: number | null = null): Promise<CardConfirmOutcome> {
  if (!withdrawal.date) return { ok: false, message: "メールに引き落とし日が無いため、登録できません。" };
  const server = await connectedServerFor(userId, "aide");
  if (!server) return { ok: false, message: "AIDEが接続されていません。設定の接続から繋いでください。" };
  const check = evaluateCardWithdrawal(withdrawal, await loadCardItems(userId), messageId);
  if (!check || check.status === "unknown" || check.status === "none") return { ok: false, message: "Asset Managerの見込みを確かめられなかったため、登録しませんでした。" };
  // 額が一致していても、確定額として記録すれば Asset Manager で「推計」から「確定」に変わる（#1196）
  if (check.status === "confirmed") return { ok: false, message: "このメールの額はすでに登録されています。" };
  const target = pickCardTarget(check, cardId);
  if (!target) return { ok: false, message: "カードを確かめられなかったため、登録しませんでした。「確認し直す」を押してから選んでください。" };
  try {
    const json = await callCardWithdrawalWriteToolJson(server, "confirm_card_withdrawal", cardConfirmArgs(target, messageId));
    const result = json.result === "unchanged" || json.result === "created" ? json.result : "replaced";
    const previous = typeof json.previousAmountJpy === "number" ? json.previousAmountJpy : null;
    // 確認待ちの「メールで対応する」から外す（#1422。この登録は他の控えを残さない）
    await markMailHandled(userId, messageId);
    return { ok: true, result, previousAmount: previous, card: { status: "confirmed", cardName: target.cardName, paymentDate: target.paymentDate, amount: withdrawal.amount } };
  } catch (error) {
    console.error("[aide-bot] カード引き落とし見込みの上書きに失敗した", error instanceof Error ? error.message : error);
    const reason = error instanceof McpCallError && error.reason ? `（${error.reason}）` : "";
    return { ok: false, message: `登録できませんでした${reason}。時間をおいて試してください。` };
  }
}
