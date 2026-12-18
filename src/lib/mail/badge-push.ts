import { allowedUserIds } from "@/lib/allowed-user-ids";
import { db } from "@/lib/db";
import { listMail } from "@/lib/mail/aide-client";
import { countUnread } from "@/lib/mail/unread-count";
import { isApnsConfigured, sendApnsBadgeToUser, usersWithApnsDevices } from "@/lib/push/apns";
import { badgeGeneration, rememberSentBadge, shouldSendBadge } from "@/lib/push/badge-state";

/**
 * iOSアプリを閉じている間も、アイコンのバッジを未読メール件数へ合わせる（#1729）。**サーバー専用。**
 *
 * メールの新着確認（cron・Gmailのpush通知）の後に呼ぶ。通知の種類「必要なメール」のオン・オフには関わらない。
 * 件数は一覧のキャッシュを通さず取り直す（受信直後に古い件数を送らないため）。取得できない・一部のアカウントが
 * 読めない回は送らない（端末は前の数字のまま）。例外は投げない。
 */

type BadgeUser = { id: string; email: string | null };

const queues = new Map<string, Promise<void>>();

export async function pushMailBadges(): Promise<void> {
  if (!isApnsConfigured()) return;
  try {
    const ids = await allowedUserIds(await usersWithApnsDevices());
    if (ids.length === 0) return;
    const users = await db.user.findMany({
      where: { id: { in: ids }, email: { not: null }, appBadgeEnabled: true },
      select: { id: true, email: true },
    });
    await Promise.all(users.map(enqueue));
  } catch (error) {
    console.error("[aide-bot] バッジの更新に失敗した", error instanceof Error ? error.message : error);
  }
}

/** 利用者ごとに直列にする（cronとpush通知が重なって、古い件数が後から届かないように）。 */
function enqueue(user: BadgeUser): Promise<void> {
  const next = (queues.get(user.id) ?? Promise.resolve())
    .then(() => pushBadge(user))
    .catch((error: unknown) => {
      console.error("[aide-bot] バッジの更新に失敗した", error instanceof Error ? error.message : error);
    });
  queues.set(user.id, next);
  return next;
}

async function pushBadge(user: BadgeUser): Promise<void> {
  const generation = badgeGeneration(user.id);
  const page = await listMail(user, { view: "unread" });
  if (!page.ok || page.value.partial) return;
  const count = countUnread(page.value.messages);
  if (!shouldSendBadge(user.id, count)) return;
  const { delivered } = await sendApnsBadgeToUser(user.id, count);
  if (delivered > 0) rememberSentBadge(user.id, count, generation);
}
