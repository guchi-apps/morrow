"use client";

import { useEffect, useRef, useState } from "react";

import { cn } from "@/lib/utils";

import type { TopicRow } from "@/lib/topics";

type Props = {
  topic: Pick<TopicRow, "title" | "url" | "imageUrl" | "sourceName">;
  className?: string;
};

/**
 * 記事の見た目（#1269）。元記事の共有用の画像を出し、無い・読めないときはリンクカードにする。
 *
 * 画像は端末が媒体のサイトから直接読む（Morrowは保存も中継もしない）。参照元は送らない。
 * 押した先は呼び出し側が決める（一覧は詳細を開き、詳細は元記事へ飛ぶ）。
 */
export function TopicVisual({ topic, className }: Props) {
  const [failed, setFailed] = useState(false);
  const ref = useRef<HTMLImageElement>(null);

  // サーバーで描いた画像は、ハイドレーションの前に読み込みが失敗しうる（`onError` が呼ばれない）。
  useEffect(() => {
    const image = ref.current;
    if (image && image.complete && image.naturalWidth === 0) setFailed(true);
  }, []);

  if (topic.imageUrl && !failed) {
    return (
      // eslint-disable-next-line @next/next/no-img-element -- 外部の画像を最適化サーバーへ通さない
      <img
        ref={ref}
        src={topic.imageUrl}
        alt=""
        loading="lazy"
        decoding="async"
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        className={cn("aspect-[1.91/1] w-full rounded-xl bg-background object-cover", className)}
      />
    );
  }

  const host = hostOf(topic.url);
  const source = topic.sourceName || host;
  if (source === "") return null;

  return (
    <div className={cn("flex items-center gap-2.5 rounded-xl border border-border px-3 py-2.5", className)}>
      <span aria-hidden="true" className="grid size-10 shrink-0 place-items-center rounded-lg bg-background font-extrabold text-muted">
        {Array.from(source)[0]}
      </span>
      <span className="min-w-0">
        <span className="line-clamp-2 text-xs font-bold leading-snug">{topic.title}</span>
        <span className="block truncate text-[0.6875rem] text-muted">{[topic.sourceName, host].filter(Boolean).join("\u3000")}</span>
      </span>
    </div>
  );
}

function hostOf(url: string | null): string {
  if (!url) return "";
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

export function ExternalArrow() {
  return (
    <svg viewBox="0 0 24 24" className="size-2.5" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M7 17 17 7" />
      <path d="M9 7h8v8" />
    </svg>
  );
}
