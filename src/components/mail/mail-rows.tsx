"use client";

import { Bell, Inbox, Star } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { hideArchived, readArchived, subscribeArchived, type ArchivedMap } from "@/lib/mail/archived-memory";
import { mailAccountKeyOf, mailAccountTone, senderName, type MailSummary } from "@/lib/mail/contract";
import { dimArchivedRows, isInboxRow, showInboxMark } from "@/lib/mail/inbox-mark";
import { cn } from "@/lib/utils";

import { FLOW_KIND_META } from "@/lib/mail/flow-summary";

import { readArchivingMap, subscribeArchiving } from "./archive-sender";
import { ACCOUNT_TONE_CLASS } from "./mail-account-chip";
import { mailTimeLabel } from "./mail-format";
import { MailNotice } from "./mail-notice";
import { SwipeArchiveRow } from "./swipe-archive-row";
import { useMailAction } from "./use-mail-action";
import { useMailPager } from "./use-mail-pager";

type Row = MailSummary & { notified: boolean; flowKinds: string[]; /** 一覧の要約（#851）。無ければnull。 */ summary: string | null };

/** 要約待ちの間、一覧を取り直す間隔と回数（作れなかった行は最後に何も出さなくなる）。 */
const SUMMARY_POLL_MS = 8000;
const SUMMARY_POLL_MAX = 6;

type Props = {
  messages: Row[];
  inTrash: boolean;
  /** 「◯分前」などの基準（サーバーで決めて渡す）。 */
  nowMs: number;
  /** 本文から一覧へ戻るときのURL。 */
  back: string;
  /** 受信トレイ表示か（アーカイブ済みを隠すのはこのときだけ）。 */
  inboxView: boolean;
  /** 1ページ目の次のページの鍵。続きはスクロールに合わせて `/api/mail/list` から足す（#887）。無ければ続きは無い。 */
  initialNextToken: string | null;
  /** 続きを取るときの条件（画面のURLと同じ）。 */
  listQuery: { view: string; acct: string | null; q: string };
  /** AI検索（#998）の行ごとの印。関連度のバッジと、理由・見つかった条件の1行。 */
  annotations?: Record<string, MailRowAnnotation>;
  /** 取得を待つ間の直前の一覧（#1389）。取り直し・スワイプの操作はしない。 */
  preview?: boolean;
};

export type MailRowAnnotation = { badge?: { label: string; strong: boolean }; note?: string };


/** 一覧の行（#683）。整理の操作は右→左スワイプのアーカイブだけ（複数選択とまとめての操作は#1319で廃止）。 */
export function MailRows({ messages: listed, inTrash, nowMs, back, inboxView, initialNextToken, listQuery, annotations, preview = false }: Props) {
  // アーカイブに成功したメールは、取り直した一覧が古くても受信トレイへ戻さない（#795）。保存はブラウザなので描画後に読む
  // 結果を待っているアーカイブ（サーバーの列で処理待ち）も隠す（#1518。作り直した一覧に処理待ちの行が戻らないように）。
  // 控えは一覧を受け取った時点のものを使い、その後は外れた分（失敗・取り下げ）だけを反映する（スワイプで畳む動きを切らない）
  const [archived, setArchived] = useState<ArchivedMap>({});
  useEffect(() => {
    const atList = readArchivingMap();
    const load = () => {
      const now = readArchivingMap();
      const archiving = Object.fromEntries(Object.keys(atList).filter((id) => id in now).map((id) => [id, 0]));
      setArchived({ ...readArchived(), ...archiving });
    };
    load();
    const offArchived = subscribeArchived(load);
    const offArchiving = subscribeArchiving(load);
    return () => {
      offArchived();
      offArchiving();
    };
  }, [listed]);
  // 続きのページ（#887）。先頭ページが取り直されても（router.refresh）、足した続きは保つ
  const { extra, hasMore, status, sentinelRef, retry, refreshPages } = useMailPager<Row>(initialNextToken, listQuery);

  const base = hideArchived(listed, archived, inboxView);
  const baseIds = new Set(base.map((m) => m.id));
  const messages = [...base, ...hideArchived(extra.filter((m) => !baseIds.has(m.id)), archived, inboxView)];
  // 要約待ちの行があるあいだ、一覧を数回だけ取り直す（#851）
  const router = useRouter();
  const [polls, setPolls] = useState(0);
  const waiting = !preview && inboxView && polls < SUMMARY_POLL_MAX && (base.some((m) => m.summary === null) || extra.some((m) => m.summary === null));
  useEffect(() => {
    if (!waiting) return;
    const timer = window.setTimeout(() => {
      setPolls((n) => n + 1);
      router.refresh();
      void refreshPages((m) => m.summary === null);
    }, SUMMARY_POLL_MS);
    return () => window.clearTimeout(timer);
  }, [waiting, polls, router, refreshPages]);
  // 押した行（#699）。本文の画面へ移るまでの一瞬、押したことが分かるよう色を付ける
  const [opening, setOpening] = useState<string | null>(null);
  const { archiveRow, notice, queued } = useMailAction();
  const now = new Date(nowMs);

  return (
    <div className="flex flex-col">
      {queued > 0 && (
        <p role="status" className="flex items-center gap-2 border-b border-border px-4 py-2.5 text-xs text-muted md:px-7">
          <span aria-hidden className="size-3.5 shrink-0 animate-spin rounded-full border-2 border-border border-t-emerald-500" />
          アーカイブ中…（残り{queued}通）
        </p>
      )}
      {/* 失敗は処理中でも隠さない（本文の画面から裏で流した失敗を含む。#1023） */}
      <div className="px-4 py-2 empty:hidden md:px-7">{(queued === 0 || notice?.error) && <MailNotice notice={notice} />}</div>

      {messages.length > 0 && (
      <ul className="border-b border-border">
        {messages.map((message) => {
          const rowAccountKey = mailAccountKeyOf(message.id);
          const tone = ACCOUNT_TONE_CLASS[rowAccountKey ? mailAccountTone(rowAccountKey) : "coral"];
          const href = `/mail/${encodeURIComponent(message.id)}?back=${encodeURIComponent(back)}`;
          const annotation = annotations?.[message.id];
          // 「すべて」表示だけ、受信トレイの行にアイコン・アーカイブ済みの行は淡く（#1033）
          const searching = listQuery.q !== "";
          const markInbox = showInboxMark(listQuery.view, searching);
          const inInbox = markInbox && isInboxRow(message.labelIds);
          const dimmed = dimArchivedRows(listQuery.view, searching) && !inInbox;
          return (
            <SwipeArchiveRow
              key={message.id}
              enabled={!preview && !inTrash && message.labelIds.includes("INBOX")}
              onArchive={async () => {
                const ok = await archiveRow(message.id, message.unread);
                // 足した続きの行は `router.refresh()` では取り直されないので、失敗・期限切れの回はここで取り直す（#1382）
                if (!ok) void refreshPages((m) => m.id === message.id);
                return ok;
              }}
              className={cn(
                "flex items-start gap-2.5 px-4 py-3 transition-colors md:items-center md:px-7",
                opening === message.id ? "bg-accent-surface" : "bg-surface hover:bg-rail",
                dimmed && "text-muted",
              )}
            >
              <Star
                className={cn("hidden size-3.5 shrink-0 md:block", message.starred ? "fill-yellow-400 text-yellow-500" : "text-border")}
                aria-label={message.starred ? "スター付き" : undefined}
                aria-hidden={message.starred ? undefined : true}
              />
              <Link
                href={href}
                onClick={(event) => {
                  // 修飾キー付き（新しいタブで開く）では、この画面の行を「開いている」印にしない
                  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                  setOpening(message.id);
                }}
                className="grid min-w-0 flex-1 gap-0.5 md:grid-cols-[170px_1fr_auto] md:items-center md:gap-3">
                <span className="flex min-w-0 items-baseline justify-between gap-2 md:contents">
                  <span className="flex min-w-0 items-center gap-1.5">
                    {markInbox &&
                      (inInbox ? (
                        <Inbox role="img" aria-label="受信トレイ" className="size-4 shrink-0 text-accent">
                          <title>受信トレイ</title>
                        </Inbox>
                      ) : (
                        <span aria-hidden className="size-4 shrink-0" />
                      ))}
                    <span className={cn("truncate text-[0.8125rem]", message.unread && "font-bold", dimmed && "font-normal text-muted")}>{senderName(message.from)}</span>
                    {annotation?.badge && (
                      <span
                        className={cn(
                          "shrink-0 rounded-md px-1.5 py-px text-[0.625rem] font-bold",
                          annotation.badge.strong ? "bg-accent-surface text-accent" : "bg-rail text-muted",
                        )}
                      >
                        {annotation.badge.label}
                      </span>
                    )}
                  </span>
                  <span className="inline-flex shrink-0 items-center gap-1.5 text-[0.6875rem] text-muted md:order-last md:text-right">
                    {/* 丸印の色＝アカウント。未読は塗り、既読は同じ色の輪（#713・#760・#789）。大きさは常に同じで日時の位置はずれない */}
                    {message.notified && <Bell role="img" aria-label="お知らせ済み" className="size-3.5 shrink-0 text-accent" />}
                    <span
                      role="img"
                      aria-label={message.unread ? "未読" : "既読"}
                      className={cn("size-2 shrink-0 rounded-full", message.unread ? tone.dot : cn("border-[1.5px]", tone.ring))}
                    />
                    {mailTimeLabel(message.receivedAt, now)}
                  </span>
                </span>
                <span className="line-clamp-2 min-w-0 text-xs text-muted md:line-clamp-1 md:text-[0.8125rem]">
                  {message.flowKinds.map((kind) => {
                    const meta = FLOW_KIND_META[kind as keyof typeof FLOW_KIND_META];
                    return meta ? (
                      <Chip key={kind} className="bg-accent-surface text-accent">
                        {meta.icon} {meta.label}
                      </Chip>
                    ) : null;
                  })}
                  <span className={cn(dimmed ? "text-muted" : "text-foreground", message.unread ? "font-bold" : "font-medium")}>
                    {message.subject || "（件名なし）"}
                  </span>
                  {message.snippet && <> — {message.snippet}</>}
                </span>
                {annotation?.note && (
                  <span className="mt-0.5 line-clamp-2 text-[0.6875rem] leading-relaxed text-muted md:col-span-3">
                    {annotation.badge ? <b className="mr-1.5 text-[0.65625rem] text-accent">AI</b> : null}
                    {annotation.note}
                  </span>
                )}
                {inboxView &&
                  (message.summary ? (
                    <span className="mt-0.5 line-clamp-2 rounded-lg bg-rail px-2.5 py-1 text-xs leading-relaxed text-foreground md:col-span-3">
                      <b className="mr-1.5 text-[0.65625rem] text-accent">AI要約</b>
                      {message.summary}
                    </span>
                  ) : waiting ? (
                    <span className="mt-0.5 flex items-center gap-1.5 text-xs text-muted md:col-span-3">
                      <span aria-hidden className="size-2.5 shrink-0 animate-spin rounded-full border-2 border-border border-t-accent" />
                      要約を作成しています…
                    </span>
                  ) : null)}
              </Link>
            </SwipeArchiveRow>
          );
        })}
      </ul>
      )}
      {hasMore && (
        <div ref={sentinelRef} className="flex min-h-10 items-center justify-center text-xs text-muted">
          {status === "error" ? (
            <button type="button" onClick={retry} className={moreButton}>
              読み込めませんでした。もう一度試す
            </button>
          ) : status === "stalled" ? (
            <button type="button" onClick={retry} className={moreButton}>
              続きを読み込む
            </button>
          ) : (
            <span className="flex items-center gap-2">
              <span aria-hidden className="size-3 animate-spin rounded-full border-2 border-border border-t-accent" />
              {status === "loading" ? "読み込んでいます…" : "続きがあります"}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

const moreButton =
  "rounded-[9px] border border-border bg-surface px-2.5 py-1.5 text-xs transition-colors hover:bg-rail-active disabled:opacity-50";

function Chip({ className, children }: { className: string; children: React.ReactNode }) {
  return (
    <span className={cn("mr-1.5 inline-block rounded-full px-1.5 py-px align-[1px] text-[0.65625rem] font-bold", className)}>
      {children}
    </span>
  );
}
