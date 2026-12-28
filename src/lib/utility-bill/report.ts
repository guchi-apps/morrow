import { isStoredUserAllowed } from "@/lib/access/client";
import { db } from "@/lib/db";
import { isPushKindEnabled } from "@/lib/push/kinds-server";
import { sendPushToUser } from "@/lib/push/subscriptions";
import {
  FAILED_NOTICE,
  STALE_NOTICE,
  billKey,
  composeBillNotice,
  isStale,
  utilityBillProblem,
  type UtilityBillReport,
} from "@/lib/utility-bill/report-core";

/**
 * 電気・ガスの請求の自動取込の報告（#1855）の記録と通知。**サーバー専用。**
 *
 * 置き場は `SecretaryEvent`（列は足していない）。**金額・使用量は持たない。**
 * - 状態の1行（鍵 `utility-run`。type は `utility-ok`／`utility-failed`、`occurredAt` が最後の報告）。
 *   止まったことを判定するのに要るので、90日の掃除の対象外
 * - 知らせ済みの印: 請求ごと（`utility-bill`）・続いている失敗（`utility-fail-alert`）・停止（`utility-stale-alert`）。
 *   **印は送信の後に作る**（#693と同じ。取りこぼすより重複を選ぶ）
 */

const STATE_KEY = "utility-run";
const FAIL_KEY = "utility-fail-alert";
const STALE_KEY = "utility-stale-alert";

type Notice = { title: string; body: string; url: string };

/** 通知の種類がオフなら送らずに済んだ扱い。全端末に届かなかった回は投げる（送り元が再送できる）。 */
async function notify(userId: string, notice: Notice, tag: string): Promise<boolean> {
  if (!(await isPushKindEnabled(userId, "utility-bill"))) return false;
  const delivered = await sendPushToUser(userId, { ...notice, tag }, { kind: "utility-bill", throwOnTotalFailure: true });
  return delivered > 0;
}

async function mark(userId: string, type: string, dedupeKey: string, occurredAt: Date): Promise<void> {
  await db.secretaryEvent.createMany({ data: [{ userId, type, dedupeKey, occurredAt }], skipDuplicates: true });
}

async function marked(userId: string, dedupeKey: string): Promise<boolean> {
  return (await db.secretaryEvent.findUnique({ where: { userId_dedupeKey: { userId, dedupeKey } }, select: { id: true } })) !== null;
}

/** 報告を受ける。知らせた通知の数を返す。 */
export async function handleUtilityBillReport(userId: string, report: UtilityBillReport): Promise<number> {
  const key = { userId_dedupeKey: { userId, dedupeKey: STATE_KEY } };
  const previous = await db.secretaryEvent.findUnique({ where: key, select: { occurredAt: true } });
  // 古い報告の送り直しでは、状態を巻き戻さない（請求の知らせは下で扱う）
  const latest = !previous || previous.occurredAt.getTime() <= report.occurredAt.getTime();
  if (latest) {
    const type = report.status === "ok" ? "utility-ok" : "utility-failed";
    await db.secretaryEvent.upsert({
      where: key,
      create: { userId, type, dedupeKey: STATE_KEY, occurredAt: report.occurredAt },
      update: { type, occurredAt: report.occurredAt },
    });
    const clear = report.status === "ok" ? [STALE_KEY, FAIL_KEY] : [STALE_KEY];
    await db.secretaryEvent.deleteMany({ where: { userId, dedupeKey: { in: clear } } });
  }

  let sent = 0;
  for (const bill of report.bills) {
    const dedupeKey = billKey(bill);
    if (await marked(userId, dedupeKey)) continue;
    if (await notify(userId, composeBillNotice(bill), dedupeKey)) sent += 1;
    await mark(userId, "utility-bill", dedupeKey, report.occurredAt);
  }

  if (latest && report.status === "failed" && !(await marked(userId, FAIL_KEY))) {
    if (await notify(userId, FAILED_NOTICE, FAIL_KEY)) sent += 1;
    await mark(userId, "utility-fail-alert", FAIL_KEY, report.occurredAt);
  }
  return sent;
}

/**
 * 報告が途絶えていたら1回だけ知らせる（`/api/mail/cron` から）。**一度も報告の無いうちは何もしない**
 * （subpc側を設定するまで「止まっている」と言わないため）。
 */
export async function checkUtilityBillStale(now = new Date()): Promise<void> {
  const rows = await db.secretaryEvent.findMany({
    where: { dedupeKey: STATE_KEY },
    select: { userId: true, occurredAt: true, user: { select: { supabaseUserId: true, email: true } } },
  });
  for (const row of rows) {
    if (!isStale(row.occurredAt, now) || (await marked(row.userId, STALE_KEY))) continue;
    if (!(await isStoredUserAllowed(row.user))) continue;
    await notify(row.userId, STALE_NOTICE, STALE_KEY);
    await mark(row.userId, "utility-stale-alert", STALE_KEY, now);
  }
}

/** いまの不調（確認待ちの「うまくいかなかった」用）。無ければnull。 */
export async function currentUtilityBillProblem(userId: string, now = new Date()) {
  const rows = await db.secretaryEvent.findMany({
    where: { userId, dedupeKey: { in: [STATE_KEY, FAIL_KEY] } },
    select: { dedupeKey: true, type: true, occurredAt: true },
  });
  const state = rows.find((row) => row.dedupeKey === STATE_KEY);
  if (!state) return null;
  const failedSince = rows.find((row) => row.dedupeKey === FAIL_KEY)?.occurredAt ?? null;
  return utilityBillProblem({ failed: state.type === "utility-failed", lastRunAt: state.occurredAt, failedSince }, now);
}
