"use client";

import { Loader2 } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent, type KeyboardEvent } from "react";

import type { SessionSummary } from "@/lib/hermes/contract";
import { saveMailChatDraft } from "@/lib/hermes/mail-chat-draft";
import { lastActiveLabel, sessionLabel } from "@/lib/hermes/session-list-view";
import { orderChatExamples } from "@/lib/mail/chat-examples";

/**
 * メールについてHermesのチャットで頼む（#1284。#784のCodexのその場の指示を置き換えた）。「AIの分析」カードの末尾に置く。
 *
 * - 送ると頼みごとを端末に控え（`mail-chat-draft.ts`。URLに本文を載せない）、`/chat?mail=<id>` へ移る。チャット画面が
 *   新しい会話として自動で送り、サーバーがメールの件名・本文・紐づけ済みの予定・タスクを添えてメールへ結ぶ
 * - 下に「このメールのチャット」（`GET /api/hermes/sessions?mail=<id>`）を並べ、押すとその会話を続きから開く
 * - Hermesのprofileの持ち主だけに出す（呼び出し側が決める）
 */

/** 入力の上限（チャット画面の入力欄と同じ）。 */
const INPUT_MAX = 4000;

type SessionsState = { status: "loading" } | { status: "ok"; sessions: SessionSummary[]; loadedAt: number } | { status: "error"; message: string };

export function MailChat({ id, kinds }: { id: string; kinds: readonly string[] }) {
  const router = useRouter();
  const [input, setInput] = useState("");
  const [moving, setMoving] = useState(false);
  const [sessions, setSessions] = useState<SessionsState>({ status: "loading" });

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(`/api/hermes/sessions?mail=${encodeURIComponent(id)}`, { cache: "no-store", signal: controller.signal });
        const data = (await response.json().catch(() => null)) as { sessions?: SessionSummary[]; error?: unknown } | null;
        if (controller.signal.aborted) return;
        if (response.ok && Array.isArray(data?.sessions)) setSessions({ status: "ok", sessions: data.sessions, loadedAt: Date.now() });
        else setSessions({ status: "error", message: typeof data?.error === "string" && data.error !== "" ? data.error : "会話の一覧を読み込めませんでした。" });
      } catch {
        if (!controller.signal.aborted) setSessions({ status: "error", message: "会話の一覧を読み込めませんでした。" });
      }
    })();
    return () => controller.abort();
  }, [id]);

  function start(text: string) {
    const message = text.trim();
    if (message === "" || moving) return;
    setMoving(true);
    saveMailChatDraft(id, message);
    router.push(`/chat?mail=${encodeURIComponent(id)}`);
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    start(input);
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    // Ctrl/⌘+Enterで送る（Enterだけは改行。変換中は何もしない）
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && !event.nativeEvent.isComposing) {
      event.preventDefault();
      start(input);
    }
  }

  const examples = orderChatExamples(kinds);
  const past = sessions.status === "ok" ? sessions.sessions : [];

  return (
    <div className="border-t border-border pt-2">
      <p className="mb-1.5 text-[0.6875rem] text-muted">💬 このメールについてチャットで頼む</p>

      {/* 折り返さず1行の横スクロール。右端をフェードさせて続きがあることを示す（#1138） */}
      <div
        aria-label="頼み方の候補"
        className="mb-2 flex gap-1.5 overflow-x-auto overscroll-x-contain pb-1 [-webkit-mask-image:linear-gradient(90deg,#000_calc(100%-1.75rem),transparent)] [mask-image:linear-gradient(90deg,#000_calc(100%-1.75rem),transparent)] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {examples.map((example) => (
          <button
            key={example}
            type="button"
            disabled={moving}
            onClick={() => start(example)}
            className="shrink-0 whitespace-nowrap rounded-full border border-border bg-background px-2.5 py-1 text-[0.6875rem] transition-colors hover:bg-rail-active disabled:opacity-50"
          >
            {example}
          </button>
        ))}
      </div>

      <form onSubmit={submit} className="flex items-end gap-1.5">
        <label className="sr-only" htmlFor={`mail-chat-${id}`}>
          このメールについて頼みたいこと
        </label>
        <textarea
          id={`mail-chat-${id}`}
          rows={1}
          maxLength={INPUT_MAX}
          value={input}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={onKeyDown}
          placeholder="頼みたいことを書く…"
          // 入力文字は16px（iOSの自動拡大を避ける下限。globals.css）のまま、プレースホルダーだけ小さくする（#1138）
          className="field-sizing-content max-h-40 min-h-9 flex-1 resize-none rounded-[10px] border border-border bg-background px-2.5 py-2 text-sm placeholder:text-xs"
        />
        <button
          type="submit"
          disabled={moving || input.trim() === ""}
          className="inline-flex shrink-0 items-center gap-1 rounded-[10px] bg-accent px-3.5 py-2 text-xs font-bold text-accent-foreground disabled:opacity-50"
        >
          {moving && <Loader2 className="size-3 animate-spin" aria-hidden="true" />}
          チャットで送る →
        </button>
      </form>
      <p className="mt-1.5 text-[0.6875rem] text-muted">
        送るとチャット画面へ移り、このメールについての会話として続きます。会話で作ったタスク・予定はこのメールに紐づきます。
      </p>

      {(sessions.status === "error" || past.length > 0) && (
        <div className="mt-3">
          <p className="mb-1.5 text-[0.6875rem] text-muted">🗂 このメールのチャット</p>
          {sessions.status === "error" ? (
            <p className="text-[0.6875rem] text-muted">{sessions.message}</p>
          ) : (
            <ul className="overflow-hidden rounded-[10px] border border-border">
              {past.map((session) => (
                <li key={session.sessionId} className="border-t border-border first:border-t-0">
                  <Link
                    href={`/chat?session=${encodeURIComponent(session.sessionId)}`}
                    prefetch={false}
                    className="flex items-baseline justify-between gap-2 px-3 py-2 transition-colors hover:bg-rail-active"
                  >
                    <span className="min-w-0 truncate">{sessionLabel(session.title)}</span>
                    <span className="shrink-0 text-[0.6875rem] text-muted">
                      {[sessions.status === "ok" ? lastActiveLabel(session.lastActiveAt, sessions.loadedAt) : null, `${session.messageCount}件`]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
