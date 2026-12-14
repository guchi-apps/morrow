"use client";

import { useCallback, useEffect, useState } from "react";

import type { MainSessionStatus } from "@/lib/hermes/main-session";

const ENDPOINT = "/api/hermes/main/roll";

const sinceFormat = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  month: "numeric",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

/** 状態を読む（POSTは区切りの印を付ける）。失敗はnull。409（実行中）も状態を返す。 */
async function fetchStatus(method: "GET" | "POST"): Promise<MainSessionStatus | null> {
  try {
    const response = await fetch(ENDPOINT, { method, cache: "no-store" });
    if (!response.ok && response.status !== 409) return null;
    return (await response.json()) as MainSessionStatus;
  } catch {
    return null;
  }
}

/** 裏のHermesセッションの手動の区切り（#1663）。画面の会話は1本のままで、次の送信から新しいセッションになる。 */
export function SessionCard() {
  const [status, setStatus] = useState<MainSessionStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const apply = useCallback((next: MainSessionStatus | null, failure = "状態を確認できませんでした。") => {
    if (next) setStatus(next);
    setError(next ? null : failure);
  }, []);

  const reload = useCallback(() => fetchStatus("GET").then((next) => apply(next)), [apply]);

  // 開いたときと、アプリ・タブへ戻ったときに取り直す（返答が終わっていれば押せるようになる）
  useEffect(() => {
    void reload();
    const onVisible = () => {
      if (document.visibilityState === "visible") void reload();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [reload]);

  async function roll() {
    setBusy(true);
    apply(await fetchStatus("POST"), "切り替えられませんでした。");
    setBusy(false);
  }

  const state = status?.state;

  return (
    <section className="flex flex-col gap-3">
      <header>
        <h3 className="text-sm font-medium">会話のセッション</h3>
        <p className="mt-1.5 text-[0.8125rem] leading-relaxed text-muted">
          指示文や記憶の変更を、次の返答から反映したいときに使います。チャットの過去の発言は消えません。
        </p>
      </header>
      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-surface px-4 py-3.5">
        <div role="status" className="min-w-[11rem] flex-1">
          {state === "pending" ? (
            <>
              <p className="text-sm font-medium text-fair">✓ 次の送信から新しいセッションになります</p>
              <p className="text-xs text-muted">要点を作業メモにまとめて引き継ぎます。まとめられないときは、前の作業メモのまま始まります</p>
            </>
          ) : state === "none" ? (
            <p className="text-sm font-medium">次の送信は新しいセッションで始まります</p>
          ) : (
            <>
              <p className="text-sm font-medium">いまのセッション</p>
              <p className="text-xs text-muted">
                {status?.since ? `${sinceFormat.format(new Date(status.since))} から続いています` : error ? "状態が分かりません" : "確認しています…"}
              </p>
            </>
          )}
        </div>
        <button
          type="button"
          disabled={busy || state !== "ready"}
          onClick={roll}
          className="min-h-10 shrink-0 rounded-full border border-accent px-4 text-[0.8125rem] font-semibold text-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:border-border disabled:text-muted"
        >
          {busy ? "切り替えています…" : "新しいセッションにする"}
        </button>
      </div>
      {state === "busy" && (
        <p className="text-xs leading-relaxed text-accent">
          秘書が返答中か、承認・質問の回答待ちのため、いまは切り替えられません。チャットで終えてから、もう一度お試しください。
        </p>
      )}
      {error && (
        <p role="alert" className="text-xs text-danger">
          {error}
          <button type="button" onClick={() => void reload()} className="ml-2 underline underline-offset-2">
            もう一度確認する
          </button>
        </p>
      )}
    </section>
  );
}
