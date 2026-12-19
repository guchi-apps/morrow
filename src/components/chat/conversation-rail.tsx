"use client";

import { Activity, ListChecks, Mail, MessageSquare, Newspaper, Settings, Sun } from "lucide-react";
import Link from "next/link";

import { AppLogo } from "@/components/brand/app-icon";
import type { SubsessionListItem } from "@/lib/subsession/core";
import { cn } from "@/lib/utils";

import { AccountMenu } from "./account-menu";
import { MemoryPendingBadge } from "./memory-pending-badge";
import { MenuBadge } from "./menu-badge";

type Props = {
  /** 確認待ち（`/`。#1421）を開いているか。 */
  isDashboardActive: boolean;
  /** 設定の画面（一般・モデル・スキル・記憶。#46・#1244）のどれかを開いているか。 */
  isSettingsActive: boolean;
  /** ニュースの画面を開いているか（#144）。 */
  isTopicsActive: boolean;
  /** メールの画面を開いているか（#683）。 */
  isMailActive: boolean;
  isWeatherActive: boolean;
  /** 地震の画面を開いているか（#1703）。Hermes profileの持ち主にだけリンクを出す。 */
  isQuakeActive?: boolean;
  /** チャットの画面を開いているか（#794）。 */
  isChatActive: boolean;
  /** 「確認待ち」の画面の件数（#1421）。 */
  pendingCount: number;
  /** Hermesの確認待ちの件数（#794）。0のときはバッジを出さない。 */
  pendingProposalCount: number;
  /** 溜まっているニュースの件数（#144）。0のときは数字を出さない。 */
  topicCount: number;
  userLabel: string;
  showHermesProfile?: boolean;
  appVersion: string;
  /** メールの未読件数バッジ（#877）。AIDE待ちなので `Suspense` で後から流れてくる。 */
  mailBadgeSlot?: React.ReactNode;
  onNavigate?: () => void;
  /** 別の会話の一覧（#1749）。0件なら見出しも出さない。 */
  subsessions?: SubsessionListItem[];
  /** 開いている画面（別の会話の選択状態に使う）。 */
  pathname?: string;
};

/**
 * 左のメニュー。PCでは常に見えている左の帯、スマホではドロワーの中身として同じものを使う。
 *
 * 上から各画面へのリンク、下端に利用者名と設定の1行（#1301）。会話は1本なので会話の一覧は置かない（#1614）。
 */
export function ConversationRail({
  isDashboardActive,
  isSettingsActive,
  isTopicsActive,
  isMailActive,
  isWeatherActive,
  isQuakeActive = false,
  isChatActive,
  pendingCount,
  pendingProposalCount,
  topicCount,
  userLabel,
  showHermesProfile = false,
  appVersion,
  mailBadgeSlot,
  onNavigate,
  subsessions = [],
  pathname = "",
}: Props) {
  // 別の会話を開いている間は「チャット」ではなく一覧の行を選択状態にする
  const chatSelected = isChatActive && !pathname.startsWith("/chat/sub/");
  return (
    // 低い画面（iPhoneの横向きなど）で下のリンクが切れないよう、帯ごとスクロールできるようにする
    <div className="flex h-full min-h-0 flex-col overflow-y-auto bg-rail">
      <div className="shrink-0 pb-3.5 pt-4">
        <AppLogo className="px-4 text-xl" />
      </div>

      <nav aria-label="画面" className="shrink-0 border-b border-border pb-2">
        {/* チャット（#794）。Hermes Agentへ指示する窓口で、画面へのリンク列の先頭（#1730）。確認待ちがあれば件数を出す。 */}
        <Link
          href="/chat"
          onClick={onNavigate}
          aria-current={chatSelected ? "page" : undefined}
          className={cn(
            "mx-2.5 mt-1 flex items-center justify-between gap-2 rounded-[9px] px-2.5 py-2 text-[0.8125rem] transition-colors hover:bg-rail-active focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
            chatSelected && "bg-rail-active",
          )}
        >
          <span className="flex items-center gap-1.5">
            <MessageSquare className="size-3.5 text-muted" aria-hidden="true" />
            チャット
          </span>
          <MenuBadge count={pendingProposalCount} label={`承認待ちの提案${pendingProposalCount}件`} />
        </Link>

        {/* 確認待ち（#1421）。チャットの下に置く（#1730）。 */}
        <Link
          href="/pending"
          onClick={onNavigate}
          aria-current={isDashboardActive ? "page" : undefined}
          className={cn(
            "mx-2.5 mt-1 flex items-center justify-between gap-2 rounded-[9px] px-2.5 py-2 text-[0.8125rem] transition-colors hover:bg-rail-active focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
            isDashboardActive && "bg-rail-active",
          )}
        >
          <span className="flex items-center gap-1.5">
            <ListChecks className="size-3.5 text-muted" aria-hidden="true" />
            確認待ち
          </span>
          <MenuBadge count={pendingCount} label={`確認待ち${pendingCount}件`} />
        </Link>

        {/* 天気（#695）。登録した地点の1日の予報。 */}
        <Link
          href="/weather"
          onClick={onNavigate}
          aria-current={isWeatherActive ? "page" : undefined}
          className={cn(
            "mx-2.5 mt-1 flex items-center gap-1.5 rounded-[9px] px-2.5 py-2 text-[0.8125rem] transition-colors hover:bg-rail-active focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
            isWeatherActive && "bg-rail-active",
          )}
        >
          <Sun className="size-3.5 text-muted" aria-hidden="true" />
          天気
        </Link>

        {/* 地震（#1703）。強震モニタ・通知する地点・揺れの一覧。通知と強震モニタは持ち主だけなので、リンクも持ち主にだけ出す。 */}
        {showHermesProfile && (
          <Link
            href="/quake"
            onClick={onNavigate}
            aria-current={isQuakeActive ? "page" : undefined}
            className={cn(
              "mx-2.5 mt-1 flex items-center gap-1.5 rounded-[9px] px-2.5 py-2 text-[0.8125rem] transition-colors hover:bg-rail-active focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
              isQuakeActive && "bg-rail-active",
            )}
          >
            <Activity className="size-3.5 text-muted" aria-hidden="true" />
            地震
          </Link>
        )}

        {/* メール（#683）。未読数（#877）は画面と同じ短期キャッシュ経由で後から流す。 */}
        <Link
          href="/mail"
          onClick={onNavigate}
          aria-current={isMailActive ? "page" : undefined}
          className={cn(
            "mx-2.5 mt-1 flex items-center justify-between gap-2 rounded-[9px] px-2.5 py-2 text-[0.8125rem] transition-colors hover:bg-rail-active focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
            isMailActive && "bg-rail-active",
          )}
        >
          <span className="flex items-center gap-1.5">
            <Mail className="size-3.5 text-muted" aria-hidden="true" />
            メール
          </span>
          {mailBadgeSlot}
        </Link>

        {/* 仕入れたニュース（#144）。お知らせとは別の受け皿で、数字は「未読」ではなく溜まっている件数。
            見た目はチャット・メールのバッジと揃える（#877）。 */}
        <Link
          href="/topics"
          onClick={onNavigate}
          aria-current={isTopicsActive ? "page" : undefined}
          className={cn(
            "mx-2.5 mt-1 flex items-center justify-between gap-2 rounded-[9px] px-2.5 py-2 text-[0.8125rem] transition-colors hover:bg-rail-active focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
            isTopicsActive && "bg-rail-active",
          )}
        >
          <span className="flex items-center gap-1.5">
            <Newspaper className="size-3.5 text-muted" aria-hidden="true" />
            ニュース
          </span>
          <MenuBadge count={topicCount} label={`未読のニュース${topicCount}件`} />
        </Link>
      </nav>

      {/* 大きなテーマを分けた別の会話（#1749）。画面リンクと下端の行の間の空きに、題名で並べる */}
      <div className="min-h-0 flex-1">
        {subsessions.length > 0 && (
          <nav aria-label="別の会話" className="py-2">
            <h2 className="px-5 py-1 text-[0.6875rem] font-semibold text-muted">別の会話</h2>
            {subsessions.map((item) => {
              const href = `/chat/sub/${encodeURIComponent(item.sessionId)}`;
              const active = pathname === href;
              return (
                <Link
                  key={item.sessionId}
                  href={href}
                  onClick={onNavigate}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "mx-2.5 mt-0.5 flex items-center justify-between gap-2 rounded-[9px] px-2.5 py-2 text-[0.8125rem] transition-colors hover:bg-rail-active focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
                    active && "bg-rail-active",
                  )}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="size-1.5 shrink-0 rounded-full bg-accent" aria-hidden="true" />
                    <span className="truncate">{item.title}</span>
                  </span>
                  <MenuBadge count={item.pendingCount} label={`承認待ちの提案${item.pendingCount}件`} />
                </Link>
              );
            })}
          </nav>
        )}
      </div>

      {/* 下端の1行（#1301）。左は利用者名（押すとログアウト）、右は設定のアイコン。 */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-t border-border px-2.5 pb-[calc(var(--app-bottom-inset)+0.5rem)] pt-2">
        <AccountMenu userLabel={userLabel} appVersion={appVersion} />

        {/* 設定（#46）。モデル・スキル・記憶も中のタブにまとめる（#1244）。記憶の確認待ちの件数はクライアントで取り直す（#1155）。 */}
        <Link
          href="/settings"
          onClick={onNavigate}
          aria-current={isSettingsActive ? "page" : undefined}
          title="設定"
          className={cn(
            "relative grid size-11 shrink-0 place-items-center rounded-[10px] transition-colors hover:bg-rail-active focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent",
            isSettingsActive && "bg-rail-active",
          )}
        >
          <Settings className="size-5 text-muted" aria-hidden="true" />
          <span className="sr-only">設定</span>
          {showHermesProfile && (
            <span className="absolute -top-0.5 right-0">
              <MemoryPendingBadge />
            </span>
          )}
        </Link>
      </div>
    </div>
  );
}
