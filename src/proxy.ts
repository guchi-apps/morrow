import type { NextRequest } from "next/server";

import { updateSession } from "@/lib/supabase/middleware";

export default async function proxy(request: NextRequest) {
  return updateSession(request);
}

// `/.well-known/apple-app-site-association` はAppleのCDNが認証なしで取りに来る（#619）。
// ログインへのリダイレクトが返るとUniversal Linksが効かない。
// 静的アセットとPWAのmanifest・Service Workerは認証の対象外にする。ここを通すと未ログイン時に
// /login へのリダイレクトがHTMLで返り、MIMEタイプ違いで読み込みに失敗する。
//
// **`sw.js` を外すのは必須**（#79）。`.js` は除外パターンに入っていないため、public/sw.js を
// 置いただけでは `/sw.js` がここを通り、`navigator.serviceWorker.register()` が
// 「HTMLが返ってきた」として失敗する。加えて、通れば Service Worker の取得のたびに
// `supabase.auth.getUser()` の往復が入る。manifest.webmanifest とまったく同じ理由。
//
// **除外は実在する静的ファイルの完全一致だけにする**（#1480）。`.*\\.png$` や `icon` の接頭辞で
// 外すと、`/api/.../<name>.png` のようなRoute Handlerまでここを通らず、クライアントが付けた
// `x-aide-bot-supabase-user-id` が上書きも削除もされずに後段へ届き、他人になりすませる。
// `/api/` は決して除外しない。`test/proxy-matcher.test.ts` が固定する。静的ファイルを public に
// 足したら、ここへ名前を足す。
export const config = {
  matcher: [
    "/((?!_next/static/|_next/image|favicon\\.ico$|manifest\\.webmanifest$|sw\\.js$|\\.well-known/apple-app-site-association$|(?:apple-icon|icon-192|icon-512|icon-maskable-512)\\.png$|(?:icon|icon-maskable)\\.svg$).*)",
  ],
};
