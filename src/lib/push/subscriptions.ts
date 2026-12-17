import { createHash } from "node:crypto";

import webpush from "web-push";

import { db } from "@/lib/db";
import { countApnsDevices, sendApnsToUser, usersWithApnsDevices } from "@/lib/push/apns";
import { combineDeliveries, type Delivery } from "@/lib/push/delivery-core";
import type { PushKind } from "@/lib/push/kinds";
import { deviceLabelFromUserAgent } from "@/lib/push/subscriptions-core";
import { decidePush, recordHeld } from "@/lib/secretary/events";
import { VAPID_SUBJECT, isPushConfigured, pushPrivateKey, pushPublicKey } from "@/lib/push/config";

/**
 * Web Pushの購読の出し入れと送信（#79）。**サーバー専用**（Prismaとweb-pushを引き込む）。
 *
 * 端末ごとに1行持つ。1人の利用者がiPhoneとPCの両方から購読するため、「利用者に送る」は
 * 「その利用者の全購読へ送る」になる。
 */

/** ブラウザの `PushSubscription.toJSON()` の形。 */
export type PushSubscriptionInput = {
  endpoint: string;
  keys: { p256dh: string; auth: string };
};

/** 通知1件ぶんの中身。Service Worker（`public/sw.js`）がこの形を前提に組み立てる。 */
export type PushPayload = {
  title: string;
  body: string;
  /**
   * 押したときに開く先。**同じオリジンの相対パスとは限らない**（#137）。
   *
   * 急ぎのお知らせ（#115）は、積む側が付けたリンクがあればそのアプリのURLをそのまま入れる。
   * 開き分け（別オリジンは `openWindow()`）は `public/sw.js` の側で行う。
   */
  url: string;
  /** 同じ理由の通知を端末側でも上書きするための印。 */
  tag?: string;
};

/**
 * `endpoint` のハッシュ。一意制約はこちらに張る。
 *
 * endpointはブラウザベンダーが発行するURLで数百文字になることがあり、MariaDBは長いTEXTへ
 * そのまま一意制約を張れない（guchi-apps/signaly も同じ手を採っている）。
 */
export function endpointHash(endpoint: string): string {
  return createHash("sha256").update(endpoint).digest("hex");
}

/**
 * 購読を保存する（同じendpointなら上書き）。
 *
 * 上書きにするのは、同じ端末で許可を取り直すと鍵だけが変わることがあるため。行を増やすと
 * 同じ端末へ二重に送ることになる。
 */
export async function saveSubscription(params: {
  userId: string;
  subscription: PushSubscriptionInput;
  userAgent: string | null;
}): Promise<void> {
  const hash = endpointHash(params.subscription.endpoint);

  const data = {
    userId: params.userId,
    endpoint: params.subscription.endpoint,
    endpointHash: hash,
    p256dh: params.subscription.keys.p256dh,
    auth: params.subscription.keys.auth,
    deviceLabel: deviceLabelFromUserAgent(params.userAgent),
  };

  await db.pushSubscription.upsert({
    where: { endpointHash: hash },
    // 端末を別の利用者が使い始めることもあるので userId も含めて更新する。
    update: data,
    create: data,
  });
}

/** 購読を消す。他人の行を消せないよう、必ずuserIdとの組で消す。 */
export async function deleteSubscription(userId: string, endpoint: string): Promise<void> {
  await db.pushSubscription.deleteMany({
    where: { userId, endpointHash: endpointHash(endpoint) },
  });
}

/**
 * この利用者が通知を受け取れる端末の数（Web Push購読＋iOSアプリのAPNsトークン。#475）。
 * 「端末があるか」の判定（起きた合図・設定・話題の画面）は必ずこれを通す——Web購読だけを数えると、
 * アプリだけで受け取る利用者が「端末なし」として締め出される。
 */
export async function countSubscriptions(userId: string): Promise<number> {
  const [web, apns] = await Promise.all([
    db.pushSubscription.count({ where: { userId } }),
    countApnsDevices(userId),
  ]);
  return web + apns;
}

/** 通知を送れる相手（Web購読かiOSアプリの端末を1件以上持っている利用者）のID。 */
export async function usersWithSubscriptions(): Promise<string[]> {
  const rows = await db.pushSubscription.findMany({
    distinct: ["userId"],
    select: { userId: true },
    orderBy: { userId: "asc" },
  });

  const ids = new Set([...rows.map((row) => row.userId), ...(await usersWithApnsDevices())]);
  return [...ids].sort();
}

/**
 * Pushサービスが圏外の端末へ通知を預かる時間（秒）。既定の4週間だと、数週間後に古い見通しが届く。
 * 朝の見通し・急ぎのお知らせ・定時の話題はどれも半日を過ぎれば意味が薄れるので12時間にする。
 */
const PUSH_TTL_SECONDS = 12 * 60 * 60;

/** Pushサービスとの通信の上限（ミリ秒）。無いと詰まった購読が後続の送信とcronを止める。 */
const PUSH_TIMEOUT_MS = 10_000;

let configured = false;

function ensureVapid(): void {
  if (configured) return;
  webpush.setVapidDetails(VAPID_SUBJECT, pushPublicKey(), pushPrivateKey());
  configured = true;
}

/**
 * 利用者の全端末へ通知を送り、届いた件数を返す。
 *
 * **例外は投げない。** 通知はこのアプリの主機能ではなく、失敗が相談や朝の見通しの生成を
 * 巻き込んではいけない（AIDEの `src/worker/notify.ts` と同じ方針）。
 *
 * 送信が 404 / 410 で返った購読は**その場で消す**。ブラウザ側で通知を切られた・アプリを
 * ホーム画面から消された購読は二度と復活しないため、残しておくと毎回失敗し続ける。
 */
export async function sendPushToUser(
  userId: string,
  payload: PushPayload,
  options: {
    kind?: PushKind;
    /** 睡眠中でも保留せず送る（重要な通知。#1563） */
    urgent?: boolean;
    /** 配信サービスが圏外の端末へ預かる時間（秒）。遅れて届くと害になる通知（地震。#1703）だけ短くする。Web Pushは緊急度も高にする */
    ttlSeconds?: number;
    /** 送ろうとした端末のどれにも届かなかった回に投げる（送る端末が無い回は投げない）。呼び出し側が再試行する送信だけに付ける（#1717） */
    throwOnTotalFailure?: boolean;
  } = {},
): Promise<number> {
  // 通知の種類が分かる送信は、睡眠中なら送らず保留する（1日の上限は設けない。`urgent` は保留しない。#1563）（#1555。保留は種類だけ積み、
  // 起床の出来事でまとめて1通届ける）。**止める場所はここ1か所**。種類の無い送信（試しに送る・まとめ通知そのもの）は止めない。
  // 保留は呼び出し側から見て「受け付けた」ので1を返す（0だと送信失敗と読まれて再試行・二重に積まれる）。
  if (options.kind && !options.urgent) {
    const decision = await decidePush(userId);
    if (decision !== "send") {
      try {
        await recordHeld(userId, options.kind);
        return 1;
      } catch (error) {
        console.error("[aide-bot] 通知を保留できなかった（そのまま送る）", error instanceof Error ? error.message : error);
      }
    }
  }

  return sendPushImmediately(userId, payload, { ttlSeconds: options.ttlSeconds, throwOnTotalFailure: options.throwOnTotalFailure });
}

/** 保留の判定を通さずに送る。まとめ通知（起床時）の送信に使う。 */
export async function sendPushImmediately(userId: string, payload: PushPayload, options: { ttlSeconds?: number; throwOnTotalFailure?: boolean } = {}): Promise<number> {
  // Web PushとAPNs（iOSアプリ。#475）は互いに独立。片方の失敗・未設定でもう片方を止めない。
  // 両方の終わりを待ってから合成する（片方が先に例外になっても、もう片方が届いていれば送れた扱い。#1717）
  const results = await Promise.allSettled([
    sendWebPushToUser(userId, payload, options.ttlSeconds),
    sendApnsToUser(userId, payload, options).catch((error): Delivery => {
      console.error(`[aide-bot] APNsの送信で想定外の失敗: ${error instanceof Error ? error.message : "不明"}`);
      return { delivered: 0, failed: 1 };
    }),
  ]);

  return combineDeliveries(results, options);
}

/** Web Pushの購読へ送る。VAPIDが未設定なら（APNsだけの構成でも）ここだけ飛ばす。 */
async function sendWebPushToUser(userId: string, payload: PushPayload, ttlSeconds?: number): Promise<Delivery> {
  const subscriptions = await db.pushSubscription.findMany({ where: { userId } });
  if (subscriptions.length === 0) return { delivered: 0, failed: 0 };

  if (!isPushConfigured()) {
    console.error("[aide-bot] VAPIDの鍵が未設定のためWeb Pushを送れない");
    return { delivered: 0, failed: 0 };
  }

  ensureVapid();

  const body = JSON.stringify(payload);
  let delivered = 0;
  let failed = 0;

  for (const subscription of subscriptions) {
    try {
      await webpush.sendNotification(
        {
          endpoint: subscription.endpoint,
          keys: { p256dh: subscription.p256dh, auth: subscription.auth },
        },
        body,
        { TTL: ttlSeconds ?? PUSH_TTL_SECONDS, timeout: PUSH_TIMEOUT_MS, ...(ttlSeconds ? { urgency: "high" as const } : {}) },
      );

      delivered += 1;
      await db.pushSubscription.update({
        where: { id: subscription.id },
        data: { lastNotifiedAt: new Date() },
      });
    } catch (error) {
      const statusCode = (error as { statusCode?: number }).statusCode;

      if (statusCode === 404 || statusCode === 410) {
        await db.pushSubscription.delete({ where: { id: subscription.id } }).catch(() => {});
        console.warn(
          `[aide-bot] 失効した購読を削除した: ${subscription.deviceLabel} (${statusCode})`,
        );
        continue;
      }

      failed += 1;
      // 鍵の不一致・Pushサービス側の障害・名前解決の失敗など。
      //
      // **ステータスコードだけをログに出さないこと。** 通信そのものが成立しなかった場合
      // （DNS・TLS・接続拒否）は `statusCode` が付かず、「不明」としか残らないため、
      // 何が起きたのか手掛かりが1つも残らない。原因はほぼ例外のメッセージ側にある。
      const reason = statusCode ?? (error instanceof Error ? error.message : "不明");
      console.error(
        `[aide-bot] 通知の送信に失敗した: ${subscription.deviceLabel} (${String(reason).slice(0, 200)})`,
      );
    }
  }

  return { delivered, failed };
}
