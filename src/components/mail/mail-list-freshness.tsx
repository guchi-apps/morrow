"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition, type ReactNode } from "react";

import { forgetListSnapshot, saveListSnapshot } from "@/lib/mail/list-snapshot";
import type { MailListRow } from "@/lib/mail/list-rows";

/** 「一覧を更新しています…」の1行。最終確認の表示（`children` の位置）と同じ高さにして、ずれないようにする。 */
export function MailUpdatingLine() {
  return (
    <p role="status" className="flex items-center justify-end gap-1.5 whitespace-nowrap text-[0.625rem] leading-snug text-muted sm:text-[0.6875rem]">
      <span aria-hidden className="size-2.5 shrink-0 animate-spin rounded-full border-2 border-border border-t-accent motion-reduce:animate-none" />
      一覧を更新しています…
    </p>
  );
}

/**
 * サーバーが古い一覧を出した回（`stale`）は、取り直しの完了を待ってから画面を差し替える（#1389）。
 * その間は最終確認の代わりに「更新しています」を出す。
 * `renderedAt` はサーバーが描いた時刻。取り直し中の整理操作で `stale` のまま描き直された回も、もう一度取り直す（#1403）。
 */
export function MailListFreshness({
  stale,
  renderedAt,
  view,
  account,
  children,
}: {
  stale: boolean;
  renderedAt: number;
  view: string;
  account: string | null;
  children: ReactNode;
}) {
  const router = useRouter();
  const [waiting, setWaiting] = useState(stale);
  const [refreshing, startRefresh] = useTransition();
  const [seenAt, setSeenAt] = useState(renderedAt);
  if (seenAt !== renderedAt) {
    setSeenAt(renderedAt);
    setWaiting(stale);
  }

  useEffect(() => {
    if (!stale) return;
    let cancelled = false;
    const params = new URLSearchParams();
    if (view !== "inbox") params.set("view", view);
    if (account) params.set("acct", account);
    fetch(`/api/mail/revalidate?${params}`, { method: "POST", cache: "no-store" })
      .then((response) => {
        if (cancelled) return;
        if (response.ok) startRefresh(() => router.refresh());
        setWaiting(false);
      })
      // 通信できなかった回は、いまの表示のまま
      .catch(() => {
        if (!cancelled) setWaiting(false);
      });
    return () => {
      cancelled = true;
    };
  }, [stale, renderedAt, view, account, router]);

  return waiting || refreshing ? <MailUpdatingLine /> : <>{children}</>;
}

/** 表示した一覧を控える。`rows` が無い回（失敗・欠落・0件）は、古い控えを捨てる。 */
export function MailListKeeper({ view, account, rows, nowMs }: { view: string; account: string | null; rows: MailListRow[] | null; nowMs: number }) {
  useEffect(() => {
    if (rows) saveListSnapshot(view, account, { rows, nowMs });
    else forgetListSnapshot(view, account);
  }, [view, account, rows, nowMs]);
  return null;
}
