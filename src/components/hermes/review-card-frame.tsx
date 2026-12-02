import Link from "next/link";
import type { ReactNode } from "react";

import type { ReviewAction, ReviewWording } from "@/lib/hermes/review-list";

/**
 * チャットに出す確認カード（#1354）だけが足す部品。記憶・スキルの画面と同じカードの見出しと末尾を差し替える。
 */
export type ChatReviewProps = {
  /** この画面で押した結果。押す前は null。 */
  resolved: ReviewAction | null;
  onDone: (action: ReviewAction) => void;
  /** 別の画面で処理済みだった（取り直す）。 */
  onGone: () => void;
};

export function ChatReviewHeading({ wording, resolved, icon }: { wording: ReviewWording; resolved: ReviewAction | null; icon: ReactNode }) {
  const tag =
    resolved === "approve"
      ? { text: "完了", className: "bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-300" }
      : resolved === "discard"
        ? { text: "取り下げ", className: "bg-border text-muted" }
        : { text: "確認待ち", className: "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300" };
  return (
    <div className="flex flex-wrap items-center gap-2">
      {icon}
      <h4 className="text-sm font-semibold">{wording.heading}</h4>
      <span className={`rounded-full px-2 py-px text-xs ${tag.className}`}>{tag.text}</span>
    </div>
  );
}

export function ReviewScreenLink({ href, label }: { href: string; label: string }) {
  return (
    <Link href={href} className="ml-auto self-center text-xs text-accent underline">
      {label}
    </Link>
  );
}
