import { randomUUID } from "node:crypto";

import { db } from "@/lib/db";
import { activityStatus } from "@/lib/activity/server";
import { disabledPushKinds } from "@/lib/push/kinds-server";
import type { PushKind } from "@/lib/push/kinds";
import {
  SLEEP_MAX_MS,
  composeWakeSummary,
  countByKind,
  eventDedupeKey,
  currentSleepStart,
  isSleeping,
  wakeFromStatus,
  type ParsedEvent,
} from "@/lib/secretary/events-core";
import { UTILITY_STATE_TYPES } from "@/lib/utility-bill/report-core";

/**
 * 秘書の出来事の記録と、睡眠中の通知の保留・起床時のまとめ送信（#1555）。**サーバー専用**。
 *
 * **このファイルは `push/subscriptions.ts` をimportしない**（`sendPushToUser()` が保留の判定にこちらを呼ぶため、
 * 循環を避ける）。まとめ送信の「送る」は呼び出し側が `send` として渡す。
 *
 * 持つのは種類・重複防止の鍵・時刻・相手のidだけで、件名・題名・本文は持たない（#732）。
 */

const RETENTION_DAYS = 90;

type Send = (userId: string, payload: { title: string; body: string; url: string; tag?: string }) => Promise<number>;

/** 受けた出来事を記録する。同じ `source`＋`eventId` は1回分（`duplicate`）。 */
export async function recordActivityEvent(userId: string, event: ParsedEvent): Promise<"created" | "duplicate"> {
  const result = await db.secretaryEvent.createMany({
    data: [
      {
        userId,
        type: event.type,
        dedupeKey: eventDedupeKey(event.source, event.eventId),
        occurredAt: event.occurredAt,
        refId: event.refId,
        isSleep: event.isSleep,
      },
    ],
    skipDuplicates: true,
  });
  return result.count === 1 ? "created" : "duplicate";
}

/** 睡眠中か（直近の活動の出来事から導く。状態はDBだけに持ち、プロセス内には持たない）。 */
export async function isUserSleeping(userId: string, now = new Date()): Promise<boolean> {
  const rows = await db.secretaryEvent.findMany({
    where: {
      userId,
      type: { in: ["activity.started", "activity.stopped"] },
      occurredAt: { gt: new Date(now.getTime() - SLEEP_MAX_MS - 60 * 60 * 1000) },
    },
    select: { type: true, occurredAt: true, isSleep: true },
  });
  return isSleeping(rows, now);
}

export type HoldDecision = "send" | "sleeping";

/** この通知をいま送ってよいか。**判定できなかった回は送る側へ倒す**（通知を黙って止めない）。1日の上限は設けない（#1563）。 */
export async function decidePush(userId: string, now = new Date()): Promise<HoldDecision> {
  try {
    return (await isUserSleeping(userId, now)) ? "sleeping" : "send";
  } catch (error) {
    console.error("[aide-bot] 通知を止めるかの判定に失敗した（そのまま送る）", error instanceof Error ? error.message : error);
    return "send";
  }
}

/** 保留する（種類だけ積む。件名・差出人・本文は持たない）。 */
export async function recordHeld(userId: string, kind: PushKind, now = new Date()): Promise<void> {
  await db.secretaryEvent.create({
    data: { userId, type: "held", dedupeKey: `held:${randomUUID()}`, occurredAt: now, pushKind: kind, notifiedAt: null },
  });
}

/**
 * 保留分をまとめて1通届ける。睡眠中なら何もしない（`sleeping`）。
 *
 * 先に保留の行を「通知した」へ進めた側だけが送り（重なった呼び出しで二重に送らない）、全端末に届かなかった回は戻す。
 * オフにした種類（#488）はまとめにも載せない（積んだ行は通知済みとして畳む）。
 */
export async function flushHeld(userId: string, send: Send, now = new Date()): Promise<"sleeping" | "none" | "sent" | "failed"> {
  if (await isUserSleeping(userId, now)) return "sleeping";

  const rows = await db.secretaryEvent.findMany({ where: { userId, type: "held", notifiedAt: null }, select: { id: true, pushKind: true } });
  if (rows.length === 0) return "none";

  const ids = rows.map((row) => row.id);
  const claimed = await db.secretaryEvent.updateMany({ where: { id: { in: ids }, notifiedAt: null }, data: { notifiedAt: now } });
  if (claimed.count !== ids.length) {
    // 他の呼び出しが先に取った行が混ざっていた。自分が取れた分（今回の時刻の印）は戻して、
    // 誰にも送られないまま通知済みになるのを防ぐ（残りは次の起動か相手が送る）
    await db.secretaryEvent.updateMany({ where: { id: { in: ids }, notifiedAt: now }, data: { notifiedAt: null } });
    return "none";
  }

  const disabled = await disabledPushKinds(userId);
  const counts = countByKind(rows.map((row) => row.pushKind));
  for (const kind of disabled) counts.delete(kind);
  const summary = composeWakeSummary(counts);
  if (!summary) return "none";

  const delivered = await send(userId, { ...summary, tag: "secretary-wake-summary" }).catch(() => 0);
  if (delivered === 0) {
    await db.secretaryEvent.updateMany({ where: { id: { in: ids } }, data: { notifiedAt: null } });
    return "failed";
  }
  return "sent";
}

/**
 * 起床の合図（Webhook）が届かなかったときの備え（#1563）。保留がある利用者だけ、AIDEの `get_activity_status` で
 * 睡眠が終わっているかを確かめ、終わっていれば「睡眠の終了」を記録して保留を流す。
 * **読めなかった回（未接続・取得失敗・scope不足）・名前が違って判定できない回は睡眠中のままにする**（12時間の上限に任せる）。
 */
export async function flushHeldByActivityStatus(send: Send, now = new Date()): Promise<number> {
  const users = await db.secretaryEvent.findMany({ where: { type: "held", notifiedAt: null }, distinct: ["userId"], select: { userId: true } });
  let sent = 0;
  for (const { userId } of users) {
    try {
      const rows = await db.secretaryEvent.findMany({
        where: {
          userId,
          type: { in: ["activity.started", "activity.stopped"] },
          occurredAt: { gt: new Date(now.getTime() - SLEEP_MAX_MS - 60 * 60 * 1000) },
        },
        select: { type: true, occurredAt: true, isSleep: true },
      });
      const sleepStart = currentSleepStart(rows, now);
      if (sleepStart) {
        const status = await activityStatus(userId);
        if (!status.ok || wakeFromStatus(status.status.running, sleepStart) !== "awake") continue;
        // 以後の通知を保留し続けないよう、睡眠の終了として記録する（受け口と同じ形。重複は鍵で防ぐ）
        await db.secretaryEvent.create({
          data: { userId, type: "activity.stopped", dedupeKey: `aide-status:${randomUUID()}`, occurredAt: now, isSleep: true },
        });
      }
      if ((await flushHeld(userId, send, now)) === "sent") sent += 1;
    } catch (error) {
      console.error("[aide-bot] 睡眠の終了の確認に失敗した", error instanceof Error ? error.message : error);
    }
  }
  return sent;
}

/** 保留が残っている利用者すべてを流す（cron用。12時間を超えた睡眠の保険）。 */
export async function flushAllHeld(send: Send, now = new Date()): Promise<number> {
  const users = await db.secretaryEvent.findMany({ where: { type: "held", notifiedAt: null }, distinct: ["userId"], select: { userId: true } });
  let sent = 0;
  for (const { userId } of users) {
    try {
      if ((await flushHeld(userId, send, now)) === "sent") sent += 1;
    } catch (error) {
      console.error("[aide-bot] 保留した通知のまとめ送信に失敗した", error instanceof Error ? error.message : error);
    }
  }
  return sent;
}

/** 90日を過ぎた出来事の記録を掃除する。電気・ガスの取込の状態の1行は、停止の判定に要るので残す（#1855）。 */
export async function pruneSecretaryEvents(now = new Date()): Promise<number> {
  const before = new Date(now.getTime() - RETENTION_DAYS * 24 * 60 * 60 * 1000);
  return (await db.secretaryEvent.deleteMany({ where: { createdAt: { lt: before }, type: { notIn: UTILITY_STATE_TYPES } } })).count;
}
