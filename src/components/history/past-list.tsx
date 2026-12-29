"use client";

import { Loader2 } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

import type { SessionSummary } from "@/lib/hermes/contract";
import { lastActiveLabel, sessionLabel } from "@/lib/hermes/session-list-view";

type FetchResult = { sessions: SessionSummary[] } | { error: string };

const FALLBACK_ERROR = "会話の一覧を読み込めませんでした。";

/** 一覧を取る。取れなかった回は理由（サーバーの文言）を返す（空の一覧と混ぜない）。 */
async function fetchSessions(signal?: AbortSignal): Promise<FetchResult> {
  try {
    const response = await fetch("/api/hermes/sessions", { cache: "no-store", signal });
    const data = (await response.json().catch(() => null)) as { sessions?: SessionSummary[]; error?: unknown } | null;
    if (response.ok && Array.isArray(data?.sessions)) return { sessions: data.sessions };
    // サーバーが理由を返していれば出す（「ブリッジが古い」と「届かない」を見分けられるように。#1175）
    return { error: typeof data?.error === "string" && data.error !== "" ? `${FALLBACK_ERROR}${data.error}` : FALLBACK_ERROR };
  } catch {
    return { error: FALLBACK_ERROR };
  }
}

/** 会話を1本にする前の会話の一覧（#1614。読むだけ）。`GET /api/hermes/sessions`（自分のものだけ）を読む。 */
export function PastConversationList() {
  const [sessions, setSessions] = useState<SessionSummary[] | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  // 取得した時刻（描画中に `Date.now()` を呼ばない）
  const [loadedAt, setLoadedAt] = useState(0);

  const apply = useCallback((result: FetchResult) => {
    if ("error" in result) {
      setFailure(result.error);
      return;
    }
    setLoadedAt(Date.now());
    setSessions(result.sessions);
    setFailure(null);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void fetchSessions(controller.signal).then((result) => {
      if (!controller.signal.aborted) apply(result);
    });
    return () => controller.abort();
  }, [apply]);

  return (
    <div className="flex flex-col">
      {sessions === null && failure === null && (
        <p className="flex items-center gap-1.5 py-2 text-xs text-muted">
          <Loader2 className="size-3 animate-spin" aria-hidden="true" />
          読み込んでいます…
        </p>
      )}
      {failure !== null && (
        <p role="status" className="flex flex-wrap items-center gap-2 py-2 text-xs text-muted">
          <span>{failure}</span>
          <button type="button" onClick={() => void fetchSessions().then(apply)} className="shrink-0 rounded-md border border-border bg-background px-2 py-0.5 text-foreground">
            読み込み直す
          </button>
        </p>
      )}
      {sessions !== null && sessions.length === 0 && failure === null && <p className="py-2 text-xs text-muted">過去の会話はありません。</p>}
      {sessions?.map((session) => (
        <Link
          key={session.sessionId}
          href={`/history/${encodeURIComponent(session.sessionId)}`}
          prefetch={false}
          className="block border-b border-border py-2.5 transition-colors last:border-b-0 hover:bg-rail-active focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
        >
          <span className="block truncate text-sm font-medium">{sessionLabel(session.title)}</span>
          <span className="block text-xs text-muted">
            {[session.mailId ? "📧 メール" : null, lastActiveLabel(session.lastActiveAt, loadedAt), `${session.messageCount}件`].filter(Boolean).join("\u3000")}
          </span>
        </Link>
      ))}
    </div>
  );
}
