"use client";

import { Loader2 } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";

import { UserMessage } from "@/components/hermes/chat-items";
import { ChatMarkdown } from "@/components/hermes/chat-markdown";
import type { ThreadMessage, ThreadPage } from "@/lib/chat-thread/view";
import { dayLabel, jstDayKey } from "@/lib/day-key";
import { stripImageMarkers } from "@/lib/hermes/image-core";
import { stripAttachments } from "@/lib/hermes/prompt-attachment";

const FALLBACK_ERROR = "発言を読み込めませんでした。";

async function fetchPage(id: string, before: number | null, signal?: AbortSignal): Promise<ThreadPage | { error: string }> {
  try {
    const query = before === null ? "" : `?before=${before}`;
    const response = await fetch(`/api/hermes/threads/${encodeURIComponent(id)}/messages${query}`, { cache: "no-store", signal });
    const data = (await response.json().catch(() => null)) as (Partial<ThreadPage> & { error?: string }) | null;
    if (!response.ok || !Array.isArray(data?.messages)) return { error: data?.error ?? FALLBACK_ERROR };
    return { messages: data.messages, before: data.before ?? null, missing: data.missing ?? 0 };
  } catch {
    return { error: FALLBACK_ERROR };
  }
}

/** 1つのテーマの発言と返答（#1626）。読むだけで、続きはチャットで送る。 */
export function ThreadView({ id, title }: { id: string; title: string }) {
  const router = useRouter();
  const [messages, setMessages] = useState<ThreadMessage[] | null>(null);
  const [before, setBefore] = useState<number | null>(null);
  const [missing, setMissing] = useState(0);
  const [failure, setFailure] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteFailed, setDeleteFailed] = useState(false);

  const apply = useCallback((page: ThreadPage | { error: string }) => {
    setLoading(false);
    if ("error" in page) {
      setFailure(page.error);
      return;
    }
    setFailure(null);
    setBefore(page.before);
    setMissing((count) => count + page.missing);
    setMessages((current) => [...page.messages, ...(current ?? [])]);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void fetchPage(id, null, controller.signal).then((page) => {
      if (!controller.signal.aborted) apply(page);
    });
    return () => controller.abort();
  }, [id, apply]);

  async function remove() {
    setDeleting(true);
    setDeleteFailed(false);
    const response = await fetch(`/api/hermes/threads/${encodeURIComponent(id)}`, { method: "DELETE" }).catch(() => null);
    if (!response?.ok) {
      setDeleting(false);
      setDeleteFailed(true);
      return;
    }
    router.replace("/threads");
    router.refresh();
  }

  // 日付の区切りは、自分の発言の日が変わったところに出す
  const dayStarts = new Set<ThreadMessage>();
  (messages ?? []).reduce((previous, message) => {
    if (message.role !== "user" || message.at === null) return previous;
    const day = jstDayKey(new Date(message.at));
    if (day !== previous) dayStarts.add(message);
    return day;
  }, "");

  return (
    <div className="mobile-tab-pad min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-[760px] flex-col gap-2.5 px-4 py-4 lg:px-7">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <Link href="/threads" className="text-accent underline">
            ← テーマの一覧
          </Link>
          {confirming ? (
            <span className="flex flex-wrap items-center gap-2">
              <span className="text-muted">テーマを削除しますか（会話は残ります）</span>
              <button type="button" disabled={deleting} onClick={() => void remove()} className="rounded-md border border-red-600 px-2 py-0.5 text-red-700 disabled:opacity-50 dark:text-red-300">
                削除する
              </button>
              <button type="button" disabled={deleting} onClick={() => setConfirming(false)} className="rounded-md border border-border px-2 py-0.5">
                やめる
              </button>
            </span>
          ) : (
            <button type="button" onClick={() => setConfirming(true)} className="text-muted underline">
              テーマを削除
            </button>
          )}
        </div>
        {deleteFailed && <p role="status" className="text-xs text-red-700 dark:text-red-300">削除できませんでした。もう一度お試しください。</p>}
        <h2 className="text-base font-medium">{title}</h2>

        {before !== null && (
          <button
            type="button"
            disabled={loading}
            onClick={() => {
              setLoading(true);
              void fetchPage(id, before).then(apply);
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
        {missing > 0 && <p className="text-xs text-muted">{missing}件の発言は読み込めませんでした。</p>}

        {(messages ?? []).map((message, index) => {
          const key = `${message.sessionId}:${message.at}:${index}`;
          if (message.role === "assistant") {
            return (
              <div key={key} className="min-w-0 max-w-[88%] self-start rounded-2xl rounded-bl-sm border border-border bg-surface px-3.5 py-2">
                <ChatMarkdown text={message.text} streaming={false} />
              </div>
            );
          }
          const { text, images } = stripImageMarkers(stripAttachments(message.text));
          return (
            <div key={key} className="flex min-w-0 flex-col gap-1">
              {dayStarts.has(message) && message.at !== null && (
                <p className="flex items-center gap-2 py-1 text-[11px] text-muted before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border">
                  {dayLabel(jstDayKey(new Date(message.at)))}
                </p>
              )}
              <UserMessage text={text} images={images > 0 ? images : undefined} />
              {message.at !== null && (
                <Link href={`/chat?session=${encodeURIComponent(message.sessionId)}&at=${message.at}`} className="self-end text-[11px] text-accent underline">
                  会話の中で見る
                </Link>
              )}
            </div>
          );
        })}
        {!loading && failure === null && messages?.length === 0 && <p className="text-xs text-muted">表示できる発言はありません。</p>}
      </div>
    </div>
  );
}
