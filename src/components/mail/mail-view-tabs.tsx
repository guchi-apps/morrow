"use client";

import Link from "next/link";

import { cn } from "@/lib/utils";

export type MailViewTabItem = { key: string; label: string; href: string };

type Props = {
  view: string;
  items: MailViewTabItem[];
  /** 「いま押した」チップ（#1053）。持つのは `MailSearch`（一覧もスケルトンへ替えるため）。 */
  pending: string | null;
  onSelect: (key: string | null) => void;
  /** 検索結果を出している間は薄くして押せなくする（#1054）。 */
  disabled: boolean;
};

/**
 * 表示切替（受信トレイ・未読・すべて・最近のアーカイブ・ゴミ箱）のチップ。
 * 同じ画面の `?view=` 違いへの遷移では `loading.tsx` が出ず、サーバーの一覧が届くまで旧画面が残るので、
 * 押した時点でそのチップを選択状態にする（#1053）。新しい `view` で描き直されると（`MailSearch` の `key` が
 * 変わる）押下中の状態は消える。**表示切替はこの部品だけで描く**（別に直書きすると反映が効かなくなる。#1450）。
 */
export function MailViewTabs({ view, items, pending, onSelect, disabled }: Props) {
  // 押した直後は押したチップを選択状態に見せる
  const shown = pending ?? view;
  return (
    <nav
      aria-label="表示するメール"
      // 収まらないチップは見切って、指で左右にスクロールして切り替える（ページ全体の幅は広げない）
      className={cn(
        "flex min-w-0 flex-nowrap gap-1 overflow-x-auto overscroll-x-contain text-xs transition-opacity [-ms-overflow-style:none] [scrollbar-width:none] sm:gap-1.5 [&::-webkit-scrollbar]:hidden",
        disabled && "opacity-40",
      )}
    >
      {items.map((item) => {
        const on = item.key === shown;
        const loading = pending !== null && pending !== view && item.key === pending;
        return (
          <Link
            key={item.key}
            href={item.href}
            aria-current={on ? "page" : undefined}
            aria-busy={loading || undefined}
            aria-disabled={disabled || undefined}
            tabIndex={disabled ? -1 : undefined}
            onClick={(event) => {
              // 先に×で検索をやめてもらう（#1054）
              if (disabled) {
                event.preventDefault();
                return;
              }
              // 別タブで開く操作などは遷移しないので、押下中にしない
              if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
              onSelect(item.key === view ? null : item.key);
            }}
            className={cn(
              "inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-1.5 transition-colors sm:px-3",
              on ? "border-foreground bg-foreground text-background" : "border-border bg-surface",
              disabled ? "cursor-default" : !on && "hover:bg-rail-active",
            )}
          >
            {item.label}
            {loading && (
              <span aria-hidden className="size-3 shrink-0 animate-spin rounded-full border-2 border-current border-r-transparent" />
            )}
          </Link>
        );
      })}
    </nav>
  );
}
