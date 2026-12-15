/**
 * サーバーが起動したときに1回だけ走る（Next.js の instrumentation）。
 *
 * StatusHubの共通アクセス設定（#513）へ、利用者の操作が無くても5分以内に1回は確認を送り、
 * 適用中の版を伝える（管理画面の「反映済み」の根拠になる）。4分ごと＋起動直後。
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  const { sendAccessHeartbeat } = await import("@/lib/access/client");
  void sendAccessHeartbeat();
  setInterval(() => void sendAccessHeartbeat(), 4 * 60 * 1000).unref();

  // 地震の通知（#1703）。`QUAKE_ALERT_ENABLED=1` のときだけ常駐の取得を始める（開発・CI・ビルドでは起動しない）
  if (process.env.QUAKE_ALERT_ENABLED === "1") {
    const { startQuakeLoop } = await import("@/lib/quake/alert");
    startQuakeLoop();
  }
}
