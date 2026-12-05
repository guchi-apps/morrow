import { db } from "@/lib/db";

import { DISMISSAL_RETENTION_DAYS, dismissalKeys } from "./pending-core";

/**
 * 確認待ちの印（#1422。`PendingDismissal`）。**サーバー専用。** 「対応しない」「確認した」を押した印と、確認待ちの画面の外で
 * 対応したメールの印（カード引き落としの確定・チャットの提案からの家計簿の登録）。持つのは鍵と時刻だけ。
 */

function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "P2002";
}

export async function addDismissal(userId: string, key: string): Promise<void> {
  try {
    await db.pendingDismissal.create({ data: { userId, key } });
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
  }
}

/** メールを対応済みにする。失敗しても本筋（登録）は止めない。 */
export async function markMailHandled(userId: string, messageId: string): Promise<void> {
  try {
    await addDismissal(userId, dismissalKeys.mail(messageId));
  } catch (error) {
    console.error("[aide-bot] メールを対応済みにできなかった", error instanceof Error ? error.message : error);
  }
}

export async function dismissedKeys(userId: string, keys: string[]): Promise<Set<string>> {
  if (keys.length === 0) return new Set();
  const rows = await db.pendingDismissal.findMany({ where: { userId, key: { in: keys } }, select: { key: true } });
  return new Set(rows.map((row) => row.key));
}

/** メールIDの付け替え（#1417）に合わせて印も動かす。付け替え先にあれば古い方を消す。 */
export async function rekeyMailDismissal(userId: string, from: string, to: string): Promise<void> {
  const row = await db.pendingDismissal.findUnique({ where: { userId_key: { userId, key: dismissalKeys.mail(from) } }, select: { id: true } });
  if (!row) return;
  try {
    await db.pendingDismissal.update({ where: { id: row.id }, data: { key: dismissalKeys.mail(to) } });
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    await db.pendingDismissal.delete({ where: { id: row.id } });
  }
}

/** 30日を過ぎた印を、全利用者ぶん消す（見る期間は最長14日なので、それより後の印は要らない）。 */
export async function pruneDismissals(now = new Date()): Promise<number> {
  const before = new Date(now.getTime() - DISMISSAL_RETENTION_DAYS * 24 * 60 * 60 * 1000);
  return (await db.pendingDismissal.deleteMany({ where: { createdAt: { lt: before } } })).count;
}
