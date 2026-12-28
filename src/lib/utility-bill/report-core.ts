/**
 * 電気・ガスの請求の自動取込（subpcの定期実行）の報告（#1855）の純粋な部分。DBにもネットワークにも触れない
 * （`test/utility-bill-report.test.ts`）。契約は `docs/utility-bill-report.md`。
 *
 * **金額・使用量は通知の文面にだけ使い、DBには残さない**（台帳はkurashio。#732）。
 */

/** 送り元との共有トークン名（issue-deckの共有トークン。未設定なら経路ごと401）。 */
export const UTILITY_BILL_REPORT_TOKEN = "SUBPC_MORROW_BILL_REPORT_TOKEN";

/** 最後の報告からこれを超えたら「止まっている」とみなす。ジョブは1日1回で、1回の遅れでは知らせない。 */
export const UTILITY_BILL_STALE_MS = 36 * 60 * 60 * 1000;

/** 状態の1行の種類（`SecretaryEvent.type`）。掃除の対象外にする。 */
export const UTILITY_STATE_TYPES = ["utility-ok", "utility-failed"];

const MAX_BILLS = 6;
/** 時計のずれの許容。 */
const FUTURE_TOLERANCE_MS = 5 * 60 * 1000;

const KIND_LABELS = { electricity: "電気", gas: "ガス" } as const;
export type BillKind = keyof typeof KIND_LABELS;

export type ReportedBill = {
  kind: BillKind;
  /** `YYYY-MM` */
  billingMonth: string;
  amountYen: number;
  usageValue: number | null;
  usageUnit: "kWh" | "m3" | null;
};

export type UtilityBillReport = { status: "ok" | "failed"; occurredAt: Date; bills: ReportedBill[] };

function parseBill(raw: unknown): ReportedBill | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const bill = raw as Record<string, unknown>;
  if (bill.kind !== "electricity" && bill.kind !== "gas") return null;
  if (typeof bill.billingMonth !== "string" || !/^\d{4}-(0[1-9]|1[0-2])$/.test(bill.billingMonth)) return null;
  const amount = bill.amountYen;
  if (typeof amount !== "number" || !Number.isInteger(amount) || amount < 0 || amount > 10_000_000) return null;
  const value = bill.usageValue;
  const unit = bill.usageUnit;
  const hasUsage = typeof value === "number" && Number.isFinite(value) && value >= 0 && (unit === "kWh" || unit === "m3");
  return {
    kind: bill.kind,
    billingMonth: bill.billingMonth,
    amountYen: amount,
    usageValue: hasUsage ? value : null,
    usageUnit: hasUsage ? unit : null,
  };
}

export function parseReportBody(raw: unknown, now: Date): UtilityBillReport | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const body = raw as Record<string, unknown>;
  if (body.status !== "ok" && body.status !== "failed") return null;

  if (typeof body.occurredAt !== "string") return null;
  const occurredAt = new Date(body.occurredAt);
  if (Number.isNaN(occurredAt.getTime()) || occurredAt.getTime() > now.getTime() + FUTURE_TOLERANCE_MS) return null;

  const list = body.bills ?? [];
  if (!Array.isArray(list) || list.length > MAX_BILLS) return null;
  const bills: ReportedBill[] = [];
  for (const item of list) {
    const bill = parseBill(item);
    if (!bill) return null;
    bills.push(bill);
  }
  return { status: body.status, occurredAt, bills };
}

/** 同じ請求を二度知らせないための鍵。 */
export function billKey(bill: ReportedBill): string {
  return `utility-bill:${bill.kind}:${bill.billingMonth}`;
}

export function composeBillNotice(bill: ReportedBill): { title: string; body: string; url: string } {
  const [year, month] = bill.billingMonth.split("-").map(Number);
  const usage = bill.usageValue === null ? "" : `・${bill.usageValue.toLocaleString("ja-JP")}${bill.usageUnit}`;
  return {
    title: `${KIND_LABELS[bill.kind]}の請求を取り込みました`,
    body: `${year}年${month}月分 ${bill.amountYen.toLocaleString("ja-JP")}円${usage}`,
    url: "/chat",
  };
}

export const FAILED_NOTICE = {
  title: "電気・ガスの請求の取込に失敗しました",
  body: "subpcの定期実行が失敗しました。実行履歴を確認してください。",
  url: "/pending",
};

export const STALE_NOTICE = {
  title: "電気・ガスの請求の取込が止まっています",
  body: "subpcの定期実行から報告が届いていません。実行履歴を確認してください。",
  url: "/pending",
};

export function isStale(lastRunAt: Date, now: Date): boolean {
  return now.getTime() - lastRunAt.getTime() > UTILITY_BILL_STALE_MS;
}

/**
 * 確認待ちの「うまくいかなかった」に出す1件。問題が無ければnull。
 * `failedSince` は続いている失敗の最初の回（毎日失敗しても「確認した」の印が保たれるよう、鍵に使う）。
 */
export function utilityBillProblem(
  state: { failed: boolean; lastRunAt: Date; failedSince: Date | null },
  now: Date,
): { id: string; note: string; at: Date } | null {
  if (isStale(state.lastRunAt, now)) {
    return { id: `stale:${state.lastRunAt.getTime()}`, note: "報告が届いていません（止まっている可能性があります）", at: state.lastRunAt };
  }
  if (!state.failed) return null;
  const since = state.failedSince ?? state.lastRunAt;
  return { id: `failed:${since.getTime()}`, note: "失敗しました", at: state.lastRunAt };
}
