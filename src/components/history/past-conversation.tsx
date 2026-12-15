"use client";

import { Loader2 } from "lucide-react";
import { Fragment, useCallback, useEffect, useState } from "react";

import { ChatMarkdown } from "@/components/hermes/chat-markdown";
import { ChatTimeLabel, UserMessage } from "@/components/hermes/chat-items";
import type { HistoryMessage } from "@/lib/hermes/contract";
import { dayLabel, jstDayKey } from "@/lib/day-key";
import { dayBreaks, initialChatState, restoreFromHistory, timeLabels } from "@/lib/hermes/stream-view";

type Page = { messages: HistoryMessage[]; hasMore: boolean };

async function fetchPage(sessionId: string, before: number | null, signal?: AbortSignal): Promise<Page | { error: string }> {
  try {
    const query = before === null ? "" : `?before=${before}`;
    const response = await fetch(`/api/hermes/sessions/${encodeURIComponent(sessionId)}/messages${query}`, { cache: "no-store", signal });
    const data = (await response.json().catch(() => null)) as { messages?: HistoryMessage[]; hasMore?: boolean; error?: string } | null;
    if (!response.ok || !Array.isArray(data?.messages)) return { error: data?.error ?? "会話を読み込めませんでした。" };
    return { messages: data.messages, hasMore: data.hasMore === true };
  } catch {
    return { error: "会話を読み込めませんでした。" };
  }
}

/** 過去の会話を読む（#1614）。送る欄は無い。 */
export function PastConversation({ sessionId }: { sessionId: string }) {
  const [messages, setMessages] = useState<HistoryMessage[] | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const apply = useCallback((page: Page | { error: string }) => {
    setLoading(false);
    if ("error" in page) {
      setFailure(page.error);
      return;
    }
    setFailure(null);
    setHasMore(page.hasMore);
    // 古いブリッジは `before` を無視して直近を返すので、手元より古い分だけを足す
    setMessages((current) => {
      if (current === null) return page.messages;
      const oldest = current.find((m) => m.at !== null)?.at ?? 0;
      const older = page.messages.filter((m) => m.at !== null && m.at < oldest);
      if (older.length === 0) setHasMore(false);
      return [...older, ...current];
    });
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void fetchPage(sessionId, null, controller.signal).then((page) => {
      if (!controller.signal.aborted) apply(page);
    });
    return () => controller.abort();
  }, [sessionId, apply]);

  const oldestAt = messages?.find((m) => m.at !== null)?.at ?? null;
  const items = messages ? restoreFromHistory(initialChatState, sessionId, messages).items : [];
  const times = timeLabels(items);
  const breaks = dayBreaks(items);
  const today = jstDayKey(new Date());

  return (
    <div className="flex flex-col gap-2.5">
      {hasMore && oldestAt !== null && (
        <button
          type="button"
          disabled={loading}
          onClick={() => {
            setLoading(true);
            void fetchPage(sessionId, oldestAt).then(apply);
          }}
          className="self-center rounded-full border border-border px-3 py-1 text-xs text-muted hover:bg-rail-active disabled:opacity-50"
        >
          さらに前を表示
        </button>
      )}
      {loading && (
        <p role="status" className="flex items-center gap-1.5 self-center text-xs text-muted">
          <Loader2 className="size-3 animate-spin" aria-hidden="true" />
          読み込んでいます…
        </p>
      )}
      {failure !== null && <p role="status" className="text-xs text-red-700 dark:text-red-300">{failure}</p>}
      {items.map((item) => {
        const label = times.get(item.id);
        const time = label ? <ChatTimeLabel label={label} side={item.kind === "user" ? "user" : "assistant"} /> : null;
        const dayBreak = breaks.has(item.id) ? (
          <p className="flex items-center gap-2 py-1 text-[11px] text-muted before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border">
            {breaks.get(item.id) === today ? "今日" : dayLabel(breaks.get(item.id) as string)}
          </p>
        ) : null;
        return item.kind === "user" ? (
          <Fragment key={item.id}>
            {dayBreak}
            {time}
            <UserMessage text={item.text} images={item.images} />
          </Fragment>
        ) : item.kind === "assistant" ? (
          <Fragment key={item.id}>
            {dayBreak}
            {time}
            <div className="min-w-0 max-w-[88%] self-start rounded-2xl rounded-bl-sm border border-border bg-surface px-3.5 py-2">
              <ChatMarkdown text={item.text} streaming={false} />
            </div>
          </Fragment>
        ) : null;
      })}
      {!loading && failure === null && items.length === 0 && <p className="text-xs text-muted">この会話に表示できる発言はありません。</p>}
    </div>
  );
}
