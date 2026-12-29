import { NextResponse, after } from "next/server";

import { hasValidBearer } from "@/lib/bearer-auth";
import { pruneArchiveLog } from "@/lib/mail/archive-log";
import { pushMailBadges } from "@/lib/mail/badge-push";
import { pruneAnalyses } from "@/lib/mail/analysis-store";
import { pruneListSummaries } from "@/lib/mail/list-summary";
import { pruneWorkNotes } from "@/lib/hermes/work-note";
import { pruneThreads } from "@/lib/chat-thread/assign";
import { pruneDismissals } from "@/lib/pending/dismissal";
import { pruneWebTasks } from "@/lib/web-task/store";
import { pruneQuakeData } from "@/lib/quake/settings";
import { sendPushImmediately } from "@/lib/push/subscriptions";
import { flushAllHeld, pruneSecretaryEvents } from "@/lib/secretary/events";
import { runMailChecks } from "@/lib/mail/triage";
import { checkUtilityBillStale } from "@/lib/utility-bill/report";

/**
 * 必要なメールのお知らせ（#683）の新着確認だけを起動する、メール専用のcron口（#768）。
 * vpsの `cron/crontab.txt` から2〜3分ごとに叩く（`/api/briefing` は15分ごとのまま。他の処理を巻き込まない）。
 *
 * 認証は `/api/briefing` と同じ `BRIEFING_TRIGGER_TOKEN` のBearer。**未設定なら経路ごと401**。
 * 同時実行は `runMailChecks()` の利用者ごとの `running` で1本に絞られるので、`/api/briefing` からの
 * 確認や画面の「いま確認」と重なっても二重判定にはならない（重なった回は `busy` で戻る）。
 * 新着が無い回はCodexを呼ばない。1分より短い間隔にしないこと（追加IMAPアカウントのログイン回数のため）。
 */

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function POST(request: Request) {
  if (!hasValidBearer(request.headers.get("authorization"), process.env.BRIEFING_TRIGGER_TOKEN)) {
    return NextResponse.json({ error: "認証が必要です。" }, { status: 401 });
  }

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
    // アプリを閉じている端末のバッジを未読件数へ合わせる（#1729）。自動アーカイブの後に数える
    await pushMailBadges();
    // 30日更新の無い作業メモを掃除する（#1564）
    await pruneWorkNotes().catch((error: unknown) => console.error("[aide-bot] 作業メモの掃除に失敗した", error));
    // 365日動きの無い会話のテーマを掃除する（#1626）
    await pruneThreads().catch((error: unknown) => console.error("[aide-bot] テーマの掃除に失敗した", error));
    // 30日を過ぎた一覧の要約を掃除する（#851）
    await pruneListSummaries().catch((error: unknown) => console.error("[aide-bot] 一覧の要約の掃除に失敗した", error));
    // 90日を過ぎた保存済みの分析を掃除する（#883）
    await pruneAnalyses().catch((error: unknown) => console.error("[aide-bot] 保存した分析の掃除に失敗した", error));
    // 7日を過ぎたアーカイブの控えを掃除する（#1122）
    await pruneArchiveLog().catch((error: unknown) => console.error("[aide-bot] アーカイブの控えの掃除に失敗した", error));
    // 12時間を超えた睡眠は起きたとみなし、保留した通知をまとめて届ける（#1555）
    await flushAllHeld(sendPushImmediately).catch((error: unknown) => console.error("[aide-bot] 保留した通知を流せなかった", error));
    // 電気・ガスの請求の取込の報告が途絶えていたら知らせる（#1855）
    await checkUtilityBillStale().catch((error: unknown) => console.error("[aide-bot] 電気・ガスの取込の停止を確認できなかった", error));
    // 90日を過ぎた出来事の記録を掃除する（#1555）
    await pruneSecretaryEvents().catch((error: unknown) => console.error("[aide-bot] 出来事の記録の掃除に失敗した", error));
    // 24時間を過ぎた最後の現在地と、7日を過ぎた地震の通知の控えを掃除する（#1703）
    await pruneQuakeData().catch((error: unknown) => console.error("[aide-bot] 地震の記録の掃除に失敗した", error));
    // 30日を過ぎた確認待ちの印を掃除する（#1422）
    await pruneWebTasks().catch((error: unknown) => console.error("[aide-bot] ウェブの読み取りの記録の掃除に失敗した", error));
    await pruneDismissals().catch((error: unknown) => console.error("[aide-bot] 確認待ちの印の掃除に失敗した", error));
  });

  return NextResponse.json({ ran: true });
}
