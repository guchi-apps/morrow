import type { Metadata, Viewport } from "next";
import { cookies } from "next/headers";

import { PALETTE_COOKIE, resolvePalette } from "@/lib/palette";

import "./globals.css";

export const metadata: Metadata = {
  title: "Morrow",
  description: "NotionやAIDEなどを参照し、チャットボットでプライベートを補佐するPWA",
  applicationName: "Morrow",
  appleWebApp: {
    capable: true,
    title: "Morrow",
    // PWAでは上端までアプリ側で描画し、安全領域をヘッダー色で明示的に覆う。
    statusBarStyle: "black-translucent",
  },
  icons: {
    icon: [
      { url: "/icon.svg", type: "image/svg+xml" },
      { url: "/favicon.ico", sizes: "any" },
    ],
    apple: [{ url: "/apple-icon.png", sizes: "180x180" }],
  },
};

export const viewport: Viewport = {
  // ステータスバーの色はヘッダーの背景（globals.css の --surface）に揃える（#740）。
  // ロゴの青（#344458）のままだと、ダークモードでヘッダーとの間に青い帯が出る。
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#ffffff" },
    { media: "(prefers-color-scheme: dark)", color: "#1e1f20" },
  ],
  // ホーム画面から起動したときに、ノッチ側までレイアウトを広げる。
  viewportFit: "cover",
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // 配色（#1634）は端末ごとのCookie。サーバーで付けて、開いた瞬間から選んだ色で出す。
  const palette = resolvePalette((await cookies()).get(PALETTE_COOKIE)?.value);

  return (
    <html lang="ja" data-palette={palette} className="overflow-hidden overscroll-none">
      <body className="h-[var(--app-height)] overflow-hidden overscroll-none antialiased">
        <div aria-hidden="true" className="ios-status-bar-blur-fix" />
        {children}
      </body>
    </html>
  );
}
