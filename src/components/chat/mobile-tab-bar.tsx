"use client";

import { Check, ListChecks, Mail, MessageSquare, Newspaper, Plus, Sun } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { chatLink } from "@/lib/hermes/chat-link";
import { browserStorage, clearActiveTurn, clearChatSnapshot, clearSessionId } from "@/lib/hermes/session-memory";
import { cn } from "@/lib/utils";

import { MenuBadge } from "./menu-badge";
import { useLongPress } from "./use-long-press";

type Props = {
  isDashboardActive: boolean;
  isWeatherActive: boolean;
  isChatActive: boolean;
  isMailActive: boolean;
  isTopicsActive: boolean;
  /** 「確認待ち」の画面の件数（#1421）。 */
  pendingCount: number;
  /** Hermesの確認待ちの件数（#794）。 */
  pendingProposalCount: number;
  /** 溜まっているニュースの件数（#144）。 */
  topicCount: number;
  /** メールの未読バッジ（#877）。AIDE待ちなので `Suspense` で後から流れてくる。 */
  mailBadgeSlot?: React.ReactNode;
};

const BADGE_POSITION = "absolute left-[calc(50%+4px)] top-1";

/** 「新しい会話を始めました」を出しておく時間。 */
const STARTED_HINT_MS = 1200;

/**
 * スマホ（lg未満）の下部固定ナビ（#916）。確認待ち・天気・チャット・メール・ニュースの5つ。
 * 背面がぼけて透けるピル型のバーで、選んでいる項目は丸いハイライトで示す。
 * lg以上は左の帯（`ConversationRail`）があるので出さない。設定（モデルなどを含む）は従来どおりドロワーから。
 *
 * 画面キーボードが出ている間は隠す（`html[data-keyboard="open"]`。`useVisualViewportFit()` が立てる）。
 * 余白は `ChatShell` 側が同じ条件で取っている。
 *
 * 「チャット」の長押しは新しい会話を開く（#1478）。
 */
export function MobileTabBar({
  isDashboardActive,
  isWeatherActive,
  isChatActive,
  isMailActive,
  isTopicsActive,
  pendingCount,
  pendingProposalCount,
  topicCount,
  mailBadgeSlot,
}: Props) {
  const router = useRouter();
  const [started, setStarted] = useState(false);
  const { pressing, handlers } = useLongPress(() => {
    const { startNew } = chatLink();
    if (startNew) {
      // チャット画面を開いている: 右上の＋と同じ
      startNew();
    } else {
      // 他の画面: 開いたときに前の会話を復元しないよう、端末の記憶を消してから移る。前の会話は会話の一覧に残る
      clearSessionId(browserStorage());
      clearChatSnapshot();
      clearActiveTurn();
      router.push("/chat");
    }
    setStarted(true);
  });

  useEffect(() => {
    if (!started) return;
    const timer = window.setTimeout(() => setStarted(false), STARTED_HINT_MS);
    return () => window.clearTimeout(timer);
  }, [started]);

  const tabs = [
    {
      href: "/",
      label: "確認待ち",
      Icon: ListChecks,
      active: isDashboardActive,
      badge: <MenuBadge count={pendingCount} label={`確認待ち${pendingCount}件`} className={BADGE_POSITION} />,
    },
    { href: "/weather", label: "天気", Icon: Sun, active: isWeatherActive, badge: null },
    {
      href: "/chat",
      label: "チャット",
      Icon: MessageSquare,
      active: isChatActive,
      badge: (
        <MenuBadge
          count={pendingProposalCount}
          label={`承認待ちの提案${pendingProposalCount}件`}
          className={BADGE_POSITION}
        />
      ),
    },
    {
      href: "/mail",
      label: "メール",
      Icon: Mail,
      active: isMailActive,
      badge: mailBadgeSlot ? <span className={BADGE_POSITION}>{mailBadgeSlot}</span> : null,
    },
    {
      href: "/topics",
      label: "ニュース",
      Icon: Newspaper,
      active: isTopicsActive,
      badge: (
        <MenuBadge count={topicCount} label={`未読のニュース${topicCount}件`} className={BADGE_POSITION} />
      ),
    },
  ];

  return (
    <>
      {/* 長押しの案内（#1478）。ナビの `backdrop-filter` の中に置くと固定位置がずれるので外に出す */}
      <div role="status" className="pointer-events-none fixed inset-x-0 bottom-[calc(var(--tab-bar-gap)+8rem)] z-30 flex justify-center lg:hidden">
        {pressing ? (
          <span className="new-chat-hint relative flex items-center gap-1.5 overflow-hidden rounded-full border border-border bg-surface px-4 py-2 text-[0.8125rem] font-semibold shadow-lg">
            <Plus className="size-4 text-accent" aria-hidden="true" />
            新しい会話
            <span className="new-chat-hint-bar absolute inset-x-0 bottom-0 h-[3px] bg-accent" aria-hidden="true" />
          </span>
        ) : started ? (
          <span className="flex items-center gap-1.5 rounded-full bg-accent px-4 py-2 text-[0.8125rem] font-semibold text-white shadow-lg">
            <Check className="size-4" aria-hidden="true" />
            新しい会話を始めました
          </span>
        ) : null}
      </div>

      <nav
        aria-label="メインメニュー"
        className="mobile-tab-bar fixed inset-x-[1.875rem] bottom-[var(--tab-bar-gap)] z-30 flex h-[54px] items-center rounded-full p-1 lg:hidden"
      >
        {tabs.map(({ href, label, Icon, active, badge }) => {
          const longPress = href === "/chat";
          return (
            <Link
              key={href}
              href={href}
              aria-current={active ? "page" : undefined}
              {...(longPress ? { ...handlers, draggable: false, "data-pressing": pressing || undefined } : {})}
              className={cn(
                "relative flex h-full min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-full text-[0.5938rem] text-muted transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent",
                active && "bg-foreground/10 font-medium text-accent shadow-[inset_0_1px_0_rgba(255,255,255,0.35)]",
                longPress && "tab-long-press",
              )}
            >
              <Icon className="size-[19px]" strokeWidth={1.8} aria-hidden="true" />
              <span className="max-w-full truncate">{label}</span>
              {badge}
            </Link>
          );
        })}
      </nav>
    </>
  );
}
