"use client";

import { useCallback, useEffect, useState } from "react";

// 型だけを読み込む（core.ts は node:net を引くので、画面のバンドルへ入れない）
import type { WebTaskStatus, WebTaskView } from "@/lib/web-task/core";

/**
 * ウェブを読む作業役のカード（#1574）。状態は自分で読む。指示されたリンクは、ここで押した1回だけ開く。
 * 答えは素の文章で出し、押せるのは一覧の公式ページのURLだけ。
 */

const BUTTON = "min-h-11 rounded-xl px-4 py-1.5 text-sm disabled:opacity-50";
const POLL_MS = 2_000;

const BADGES: Record<WebTaskStatus, { label: string; tone: string }> = {
  pending: { label: "確認待ち", tone: "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-300" },
  running: { label: "読んでいます", tone: "bg-accent-surface text-accent" },
  done: { label: "読みました", tone: "bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-300" },
  unconfirmed: { label: "確認できませんでした", tone: "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-300" },
  failed: { label: "失敗しました", tone: "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300" },
  cancelled: { label: "開きませんでした", tone: "bg-rail-active text-muted" },
  expired: { label: "期限切れ", tone: "bg-rail-active text-muted" },
};

/** `?` より後ろ（クエリ）があるか。秘書が見つけたURLでは、そこへ情報を載せて送らされることがある（#1608）。 */
function hasQuery(value: string): boolean {
  try {
    return new URL(value).search !== "";
  } catch {
    return false;
  }
}

function fetchedLabel(value: string): string {
  return new Intl.DateTimeFormat("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date(value));
}

export function WebTaskCard({ taskId }: { taskId: string }) {
  const [task, setTask] = useState<WebTaskView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const response = await fetch(`/api/hermes/web-tasks/${encodeURIComponent(taskId)}`, { cache: "no-store" });
      const data = (await response.json().catch(() => null)) as { task?: WebTaskView; error?: string } | null;
      if (response.ok && data?.task) {
        setTask(data.task);
        setError(null);
      } else setError(data?.error ?? "状態を取得できませんでした。");
    } catch {
      setError("通信できませんでした。");
    }
  }, [taskId]);

  useEffect(() => {
    // 初回の読み込み（stateの更新は取得の後）
    void Promise.resolve().then(refresh);
    const onVisible = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [refresh]);

  const running = task?.status === "running";
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void refresh();
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [running, refresh]);

  async function act(body: Record<string, unknown>) {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/api/hermes/web-tasks/${encodeURIComponent(taskId)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = (await response.json().catch(() => null)) as { task?: WebTaskView; error?: string } | null;
      if (response.ok && data?.task) setTask(data.task);
      else setError(data?.error ?? "操作できませんでした。");
    } catch {
      setError("通信できませんでした。");
    } finally {
      setBusy(false);
    }
  }

  if (!task) {
    return (
      <section aria-label="ウェブの読み取り" className="w-full max-w-[560px] self-start rounded-2xl border border-border bg-surface p-3.5 text-sm">
        <p className={error ? "text-danger" : "text-muted"}>{error ?? "確認しています…"}</p>
        {error ? (
          <button type="button" className={`${BUTTON} mt-2 border border-border`} onClick={() => void refresh()}>
            もう一度確認
          </button>
        ) : null}
      </section>
    );
  }

  const badge = BADGES[task.status];
  return (
    <section aria-label="ウェブの読み取り" className="w-full max-w-[560px] self-start rounded-2xl border border-border bg-surface p-3.5 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-semibold">{task.title}</span>
        <span className={`rounded-full px-2 py-px text-xs ${badge.tone}`}>{badge.label}</span>
      </div>

      {task.status === "pending" ? (
        <>
          <p className="mt-2 text-xs text-muted">
            {task.redirected
              ? "別のサイトへ転送されました。行き先を確かめてください。"
              : task.kind === "search"
                ? "秘書が検索で見つけたページです。URLを確かめてから開いてください。"
                : "URLを確かめてから開いてください。"}
            配信停止や承認など、開くだけで操作になるリンクもあります。
          </p>
          <ul className="mt-2 flex flex-col gap-2">
            {task.choices.map((choice) => (
              <li key={choice.url} className="rounded-xl border border-border p-2.5">
                <div className="font-semibold break-all">{choice.host}</div>
                {choice.label ? <div className="break-words text-xs text-muted">{choice.label}</div> : null}
                <div className="mt-1 break-all text-xs">{choice.url}</div>
                {hasQuery(choice.url) ? <p className="mt-1 text-xs text-amber-800 dark:text-amber-300">「?」より後ろの文字もそのサイトへ送られます。心当たりの無い情報が入っていたら開かないでください。</p> : null}
                <button type="button" disabled={busy} className={`${BUTTON} mt-2 bg-accent font-semibold text-accent-foreground`} onClick={() => void act({ action: "open", url: choice.url })}>
                  このURLを読む
                </button>
              </li>
            ))}
          </ul>
          <button type="button" disabled={busy} className={`${BUTTON} mt-2 border border-border`} onClick={() => void act({ action: "cancel" })}>
            開かない
          </button>
        </>
      ) : null}

      {task.status === "done" || task.status === "unconfirmed" ? (
        <p className="mt-2 whitespace-pre-wrap break-words">{task.answer ?? "答えを読み直せませんでした。"}</p>
      ) : null}
      {task.status === "failed" && task.error ? <p className="mt-2 text-danger">{task.error}</p> : null}

      {task.url ? (
        <p className="mt-2 break-all text-xs">
          根拠:{" "}
          {task.kind === "source" ? (
            <a href={task.url} target="_blank" rel="noopener noreferrer" className="text-accent underline">
              {task.url}
            </a>
          ) : (
            task.url
          )}
        </p>
      ) : task.host && task.status !== "pending" ? (
        <p className="mt-2 break-all text-xs">根拠: {task.host}</p>
      ) : null}
      {task.fetchedAt ? <p className="text-xs text-muted">取得: {fetchedLabel(task.fetchedAt)}</p> : null}
      {error ? (
        <p role="status" className="mt-2 text-xs text-danger">
          {error}
        </p>
      ) : null}
    </section>
  );
}
