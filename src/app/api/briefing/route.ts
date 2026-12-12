import { timingSafeEqual } from "node:crypto";

import { NextResponse, after } from "next/server";

import { autoRegisterForProfileOwner } from "@/lib/hermes/auto-approve";
import { sweepProposals } from "@/lib/hermes/proposals";
import { runDueSchedules } from "@/lib/hermes/schedule";
import { runMailChecks } from "@/lib/mail/triage";
import { sendPushImmediately } from "@/lib/push/subscriptions";
import { flushHeldByActivityStatus } from "@/lib/secretary/events";
import { runScheduledPushes } from "@/lib/scheduled-push";

/**
 * 定時のお知らせ・メールの新着確認（#683）・定期実行（#1363）を起動する。**cronから叩かれる、利用者のいない経路。**
 * vpsの `cron/crontab.txt` から15分ごと（毎時0・15・30・45分。`scripts/aide-bot-briefing.sh`）に叩かれる。
 *
 * 以前は朝の見通し（#79）・先回りの提案（#325）もここから起動していたが、#675で廃止した。
 * パスと `BRIEFING_TRIGGER_TOKEN` は、vpsのcrontabを変えずに済むよう名前のまま残している。
 *
 * 新しい常駐プロセスを足さないため、スケジューリングは外（`guchi-apps/vps` の
 * `cron/crontab.txt`）に任せ、ここはワンショットで走るだけにしてある。
 *
 * ```
 * 0,15,30,45 * * * /usr/local/bin/aide-bot-briefing.sh   # 中身は POST http://127.0.0.1:3103/api/briefing
 * ```
 *
 * ## 認証
 *
 * ログイン判定を挟まない。cronにはCookieもSupabaseのセッションも無い。代わりに共有
 * シークレットのBearerで守る（ログイン判定を挟まない前例として `/api/connections/callback`）。
 *
 * **`BRIEFING_TRIGGER_TOKEN` が未設定なら、この経路ごと閉じる。** 「未設定なら誰でも
 * 叩ける」にすると、設定漏れがそのまま公開エンドポイントになる（`ALLOWED_GOOGLE_EMAILS`
 * が未設定時に全員拒否なのと同じ考え方）。
 */

export const dynamic = "force-dynamic";

/**
 * 生成は道具を何度か叩くため、既定のタイムアウトでは足りないことがある。
 * cron側も `curl` が待てる範囲に収める。
 */
export const maxDuration = 300;

function safeEqual(a: string, b: string): boolean {
  const aBuf = Buffer.from(a);
  const bBuf = Buffer.from(b);
  // timingSafeEqual は長さが違うと例外を投げるため、先に長さを見る。
  if (aBuf.length !== bBuf.length) return false;
  return timingSafeEqual(aBuf, bBuf);
}

function isAuthorized(request: Request): boolean {
  const expected = process.env.BRIEFING_TRIGGER_TOKEN ?? "";
  if (expected === "") return false;

  const header = request.headers.get("authorization") ?? "";
  if (!header.startsWith("Bearer ")) return false;

  return safeEqual(header.slice("Bearer ".length), expected);
}

export async function POST(request: Request) {
  if (!isAuthorized(request)) {
    // 未設定なのか値が違うのかを区別して返さない。外から設定状況を探れないようにする。
    return NextResponse.json({ error: "認証が必要です。" }, { status: 401 });
  }

  // 定時のお知らせ（#344）。モデルを呼ばずDBを引くだけなので、応答の後（`after()`）で走らせる。
  after(async () => {
    try {
      const results = await runScheduledPushes();
      for (const { scheduleId, status, delivered, detail } of results) {
        console.info(`[aide-bot] 定時のお知らせ: ${scheduleId} ${status}（${delivered}台）${detail ? ` ${detail}` : ""}`);
      }
    } catch (error) {
      console.error("[aide-bot] 定時のお知らせに失敗した", error);
    }
  });

  // 必要なメールのお知らせ（#683）。新着があったときだけCodexで判定する。定時のお知らせとは独立に走らせる
  // （片方の失敗・待ちでもう片方を止めない）。
  after(async () => {
    try {
      for (const { userId, result } of await runMailChecks()) {
        if (result.status === "checked" && result.judged === 0 && !result.partial) continue;
        console.info(
          `[aide-bot] メールの確認: ${userId} ${result.status}（判定${result.judged}・必要${result.needed}・${result.delivered}台）` +
            `${result.partial ? " 一部のアカウントを取得できず" : ""}${result.failure ? ` ${result.failure}` : ""}`,
        );
      }
    } catch (error) {
      console.error("[aide-bot] メールの確認に失敗した", error);
    }
  });

  // チャットから登録した定期実行（#1363）。始めるまでだけ待ち、返答は溜めが読み切る。独立に走らせる。
  after(async () => {
    try {
      for (const { id, result } of await runDueSchedules()) {
        console.info(`[aide-bot] 定期実行: ${id} ${result.status}${result.status === "started" ? "" : ` ${result.message}`}`);
      }
    } catch (error) {
      console.error("[aide-bot] 定期実行の起動に失敗した", error);
    }
  });

  // 起床の合図が届かなかったときの備え（#1563）。保留がある間だけ、AIDEの活動状況から睡眠の終了を確かめて流す
  after(async () => {
    try {
      await flushHeldByActivityStatus(sendPushImmediately);
    } catch (error) {
      console.error("[aide-bot] 保留した通知の起床確認に失敗した", error);
    }
  });

  // Hermesの提案（#748）。期限切れ・実行中のまま止まった行を進め、90日を過ぎた記録を消す。独立に走らせる。
  after(async () => {
    try {
      const { expired, stale, purged } = await sweepProposals();
      if (expired + stale + purged > 0) {
        console.info(`[aide-bot] Hermesの提案: 期限切れ${expired}・結果不明へ${stale}・削除${purged}`);
      }
    } catch (error) {
      console.error("[aide-bot] Hermesの提案の掃除に失敗した", error);
    }
  });

  // 記憶・スキルの案の自動登録（#1362）。会話の後の自動見直しが作った保留の取りこぼしを拾う。失敗はログだけ
  after(async () => {
    await autoRegisterForProfileOwner();
  });

  return NextResponse.json({ ran: true });
}
