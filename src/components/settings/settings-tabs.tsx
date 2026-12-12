import Link from "next/link";

import { MemoryPendingBadge } from "@/components/chat/memory-pending-badge";
import { cn } from "@/lib/utils";

import { isSettingsSection, settingsTabsFor } from "./settings-sections";

/**
 * 設定の5画面（一般・モデル・スキル・記憶・定期実行）の共通タブ（#1244）。URLは画面ごとに分けたままなので、
 * 通知の遷移先は変わらない。`ChatShell` がこの5画面でだけ見出しの下に出す（読み込み中もタブは残る）。
 */
export function SettingsTabs({ pathname, showHermesProfile }: { pathname: string; showHermesProfile: boolean }) {
  return (
    <nav aria-label="設定の項目" className="mx-auto flex w-full max-w-3xl shrink-0 gap-1 px-4 pt-2 md:px-7">
      {settingsTabsFor(showHermesProfile).map(({ href, label }) => {
        const active = isSettingsSection(href, pathname);
        return (
          <Link
            key={href}
            href={href}
            aria-current={active ? "page" : undefined}
            className={cn(
              "flex min-h-11 flex-1 items-center justify-center gap-1.5 whitespace-nowrap border-b-2 text-[0.8125rem] transition-colors hover:bg-rail-active focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent",
              active ? "border-accent font-bold text-foreground" : "border-border text-muted",
            )}
          >
            {label}
            {href === "/memory" && <MemoryPendingBadge />}
          </Link>
        );
      })}
    </nav>
  );
}
