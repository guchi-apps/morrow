"use client";

import { AlertTriangle, Check, Loader2, Mail } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";

import { PENDING_REVIEWED_EVENT } from "@/components/chat/memory-pending-badge";
import { PendingCard as MemoryReviewCard } from "@/components/hermes/memory-card";
import { ProposalCard } from "@/components/hermes/proposal-card";
import { PendingCard as SkillReviewCard } from "@/components/hermes/skill-card";
import type { ProposalView } from "@/lib/hermes/proposal-core";
import { mergeReviews, resolveReview, type ChatReview, type ReviewFetch } from "@/lib/hermes/review-list";
import { FLOW_APP_LINKS } from "@/lib/mail/app-links";
import { isOpenProposal, type PendingFailure, type PendingMail, type PendingMailView, type TodayTask, type TodayTasksView } from "@/lib/pending/pending-core";
import { cn } from "@/lib/utils";

/**
 * 確認待ちの画面（#1421。トップ `/`）。いま自分が動く必要があるものだけを出す——「今日やる」タスクと、「承認する」
 * 提案・記憶・スキルの案、「メールで対応する」メールと「うまくいかなかった」操作（#1422）。何も無い区分は出さず、
 * 取れなかった区分は「無い」と分けて出す。メールは受信トレイを引くので別の口から後で出す。
 * 予定やタスクの一覧全体は載せない（台帳の写しを作らない）。
 */

type TaskState = TodayTasksView | null;
/** `null` は取得中。`failed` は取れなかった種類（空と混ぜない）。 */
type Proposals = { items: ProposalView[]; failed: boolean } | null;
type Reviews = { items: ChatReview[]; failed: boolean; error: string | null } | null;
type Failures = { items: PendingFailure[]; failed: boolean } | null;

const linkClass = "text-accent underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";

export function PendingView({ showApprovals }: { showApprovals: boolean }) {
  const [tasks, setTasks] = useState<TaskState>(null);
  const [proposals, setProposals] = useState<Proposals>(showApprovals ? null : { items: [], failed: false });
  const [reviews, setReviews] = useState<Reviews>(showApprovals ? null : { items: [], failed: false, error: null });
  const [mails, setMails] = useState<PendingMailView | null>(null);
  const [failures, setFailures] = useState<Failures>(showApprovals ? null : { items: [], failed: false });
  /** この画面で完了させたタスク。取り直しで一覧から消えるまで、打ち消し線で残す。 */
  const [done, setDone] = useState<ReadonlySet<string>>(new Set());
  const latestMain = useRef(0);
  const latestReviews = useRef(0);
  const router = useRouter();

  function changeProposal(next: ProposalView) {
    // 処理の前に始まった取り直しが、古い状態を後から書き戻さないようにする
    latestMain.current += 1;
    setProposals((current) => current && { ...current, items: current.items.map((p) => (p.id === next.id ? next : p)) });
    // 「チャット」のバッジはレイアウトがサーバーで数えるので、描き直して揃える（#1433）
    router.refresh();
  }
  const latestMails = useRef(0);

  const loadMain = useCallback(async () => {
    const request = ++latestMain.current;
    let data: { tasks: TodayTasksView; proposals: ProposalView[] | null; failures: PendingFailure[] | null } | null = null;
    try {
      const response = await fetch("/api/pending", { cache: "no-store" });
      if (response.ok) data = await response.json();
    } catch {
      // 下で「取得できませんでした」にする
    }
    if (request !== latestMain.current) return;
    setTasks(data?.tasks ?? { status: "failed" });
    if (!showApprovals) return;
    const failed = data?.failures ?? null;
    setFailures((current) => (failed ? { items: failed, failed: false } : { items: current?.items ?? [], failed: true }));
    const fetched = data?.proposals ?? null;
    setProposals((current) => {
      if (!fetched) return { items: current?.items ?? [], failed: true };
      // この画面で結果が出たカードは、一覧から消えても残す
      const resolved = (current?.items ?? []).filter((p) => !isOpenProposal(p.status) && !fetched.some((next) => next.id === p.id));
      return { items: [...resolved, ...fetched], failed: false };
    });
  }, [showApprovals]);

  const loadReviews = useCallback(async () => {
    if (!showApprovals) return;
    const request = ++latestReviews.current;
    let fetched: ReviewFetch = { memories: null, skills: null };
    let error: string | null = "通信できませんでした。";
    try {
      const response = await fetch("/api/hermes/reviews", { cache: "no-store" });
      const data = (await response.json().catch(() => null)) as (Partial<ReviewFetch> & { error?: string | null }) | null;
      if (response.ok && data) {
        fetched = { memories: data.memories ?? null, skills: data.skills ?? null };
        error = data.error ?? null;
      } else {
        error = data?.error ?? "取得できませんでした。";
      }
    } catch {
      // 上の既定の文言
    }
    if (request !== latestReviews.current) return;
    setReviews((current) => ({
      items: mergeReviews(current?.items ?? [], fetched),
      failed: fetched.memories === null || fetched.skills === null,
      error,
    }));
  }, [showApprovals]);

  const loadMails = useCallback(async () => {
    const request = ++latestMails.current;
    let data: PendingMailView = { status: "failed" };
    try {
      const response = await fetch("/api/pending/mail", { cache: "no-store" });
      if (response.ok) data = await response.json();
    } catch {
      // 「取得できませんでした」にする
    }
    if (request !== latestMails.current) return;
    setMails(data);
  }, []);

  const reload = useCallback(() => {
    void loadMain();
    void loadReviews();
    void loadMails();
  }, [loadMain, loadReviews, loadMails]);

  useEffect(() => {
    const timer = window.setTimeout(reload, 0);
    const again = () => {
      if (document.visibilityState !== "hidden") reload();
    };
    document.addEventListener("visibilitychange", again);
    window.addEventListener("online", again);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", again);
      window.removeEventListener("online", again);
    };
  }, [reload]);

  const taskItems = tasks?.status === "ok" ? tasks.tasks : [];
  const showTasks = tasks !== null && (tasks.status !== "ok" || taskItems.length > 0);

  const proposalItems = proposals?.items ?? [];
  const reviewItems = reviews?.items ?? [];
  const showApprovalSection = proposalItems.length > 0 || reviewItems.length > 0 || proposals?.failed === true || reviews?.failed === true;
  const approvalCount = proposalItems.filter((p) => isOpenProposal(p.status)).length + reviewItems.filter((r) => r.resolved === null).length;

  const mailItems = mails?.status === "ok" ? mails.mails : [];
  const showMails = mails !== null && (mails.status === "failed" || mailItems.length > 0);
  const failureItems = failures?.items ?? [];
  const showFailures = failureItems.length > 0 || failures?.failed === true;

  // 印を付けた行は一覧から外す（バッジは行が `PENDING_REVIEWED_EVENT` で取り直させる）
  const dismissMail = (key: string) => setMails((current) => (current?.status === "ok" ? { ...current, mails: current.mails.filter((m) => m.key !== key) } : current));
  const dismissFailure = (key: string) => setFailures((current) => current && { ...current, items: current.items.filter((f) => f.key !== key) });

  const loading = tasks === null || proposals === null || reviews === null || mails === null || failures === null;
  const shown = (
    [
      ["tasks", showTasks],
      ["approvals", showApprovalSection],
      ["mails", showMails],
      ["failures", showFailures],
    ] as const
  )
    .filter(([, visible]) => visible)
    .map(([name]) => name);
  const twoColumns = shown.length > 1;
  /** 2列（lg以上）のとき、左の列の区分に右の境界線を引く。 */
  const leftColumn = (name: (typeof shown)[number]) => twoColumns && shown.indexOf(name) % 2 === 0 && "lg:border-r";

  return (
    // `data-snapshot-pending` の間は、iOSの殻がオフライン用の控えを保存しない（`WebViewModel.swift`。#1433）
    <div className="mobile-tab-pad min-h-0 flex-1 overflow-y-auto bg-surface" data-snapshot-pending={loading ? "" : undefined}>
      <div className={cn("mx-auto grid w-full grid-cols-1 items-start", twoColumns ? "max-w-[1180px] lg:grid-cols-2" : "max-w-[640px]")}>
        {showTasks && (
          <section aria-labelledby="pending-tasks" className={cn("min-w-0 border-b border-border pb-3", leftColumn("tasks"))}>
            <SectionHead id="pending-tasks" title="今日やる" count={tasks.status === "ok" ? taskItems.filter((t) => !done.has(t.id)).length : null}>
              <a href={FLOW_APP_LINKS.task.url} target="_blank" rel="noopener noreferrer" className={cn("ml-auto text-xs", linkClass)}>
                YoteiFlow ↗
              </a>
            </SectionHead>
            {tasks.status === "failed" && <Failed onRetry={reload}>タスクを取得できませんでした。</Failed>}
            {tasks.status === "unconnected" && (
              <p className="px-4 py-2 text-[0.8125rem] text-muted md:px-7">
                AIDEが未接続です。
                <Link href="/settings" className={linkClass}>
                  設定の接続
                </Link>
                から追加すると、タスクが出ます。
              </p>
            )}
            <ul>
              {taskItems.map((task) => (
                <TaskRow key={task.id} task={task} done={done.has(task.id)} onDone={() => setDone((current) => new Set(current).add(task.id))} />
              ))}
            </ul>
          </section>
        )}

        {showApprovalSection && (
          <section aria-labelledby="pending-approvals" className={cn("min-w-0 border-b border-border pb-3", leftColumn("approvals"))}>
            <SectionHead id="pending-approvals" title="承認する" count={approvalCount === 0 && (proposals?.failed || reviews?.failed) ? null : approvalCount} />
            {proposals?.failed && <Failed onRetry={reload}>チャットの提案を取得できませんでした。</Failed>}
            {reviews?.failed && <Failed onRetry={reload}>記憶・スキルの案を取得できませんでした。{reviews.error}</Failed>}
            <div className="flex flex-col gap-3 px-4 py-1 md:px-7">
              {proposalItems.map((proposal) => (
                <ProposalCard key={proposal.id} proposal={proposal} onChange={changeProposal} back="/pending" />
              ))}
              {reviewItems.map((review) => {
                const chat = {
                  resolved: review.resolved,
                  onDone: (action: "approve" | "discard") => setReviews((current) => current && { ...current, items: resolveReview(current.items, review.key, action) }),
                  onGone: () => void loadReviews(),
                };
                return (
                  <div key={review.key} className="w-full max-w-[560px]">
                    {review.kind === "memory" ? <MemoryReviewCard memory={review.memory} chat={chat} /> : <SkillReviewCard skill={review.skill} chat={chat} />}
                  </div>
                );
              })}
            </div>
            <p className="flex flex-wrap gap-x-4 gap-y-1 px-4 pt-3 text-xs md:px-7">
              <Link href="/chat" className={linkClass}>
                チャットを開く
              </Link>
              <Link href="/memory" className={linkClass}>
                記憶を開く
              </Link>
              <Link href="/skills" className={linkClass}>
                スキルを開く
              </Link>
            </p>
          </section>
        )}

        {showMails && (
          <section aria-labelledby="pending-mails" className={cn("min-w-0 border-b border-border pb-3", leftColumn("mails"))}>
            <SectionHead id="pending-mails" title="メールで対応する" count={mails.status === "ok" ? mailItems.length : null}>
              <Link href="/mail" className={cn("ml-auto text-xs", linkClass)}>
                メールを開く
              </Link>
            </SectionHead>
            {mails.status === "failed" && <Failed onRetry={reload}>メールを取得できませんでした。</Failed>}
            {mails.status === "ok" && mails.partial && <p className="px-4 pb-1 text-xs text-danger md:px-7">一部のアカウントのメールを読めませんでした。</p>}
            <ul>
              {mailItems.map((mail) => (
                <MailRow key={mail.key} mail={mail} onDismissed={() => dismissMail(mail.key)} />
              ))}
            </ul>
          </section>
        )}

        {showFailures && (
          <section aria-labelledby="pending-failures" className={cn("min-w-0 border-b border-border pb-3", leftColumn("failures"))}>
            <SectionHead id="pending-failures" title="うまくいかなかった" count={failures?.failed && failureItems.length === 0 ? null : failureItems.length} />
            {failures?.failed && <Failed onRetry={reload}>うまくいかなかった操作を取得できませんでした。</Failed>}
            <ul>
              {failureItems.map((failure) => (
                <FailureRow key={failure.key} failure={failure} onDismissed={() => dismissFailure(failure.key)} />
              ))}
            </ul>
          </section>
        )}
      </div>

      {loading && (
        <p role="status" className="flex items-center justify-center gap-2 px-4 py-6 text-xs text-muted">
          <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
          取得しています…
        </p>
      )}
      {!loading && shown.length === 0 && <p className="px-4 py-24 text-center text-sm text-muted">いまやることはありません</p>}
    </div>
  );
}

function SectionHead({ id, title, count, children }: { id: string; title: string; count: number | null; children?: React.ReactNode }) {
  return (
    <div className="flex items-baseline gap-2 px-4 pb-1.5 pt-4 md:px-7">
      <h2 id={id} className="text-base font-bold">
        {title}
      </h2>
      {count !== null && <span className="text-xs text-muted">{count}件</span>}
      {children}
    </div>
  );
}

/** 取れなかった（赤）。「無い」とは見た目を分ける（#214）。 */
function Failed({ onRetry, children }: { onRetry: () => void; children: React.ReactNode }) {
  return (
    <div role="status" className="mx-4 my-2 rounded-[10px] bg-danger-surface px-3 py-2.5 text-[0.8125rem] leading-relaxed text-danger md:mx-7">
      {children}
      <button type="button" onClick={onRetry} className="ml-2 underline underline-offset-2">
        もう一度取得
      </button>
    </div>
  );
}

function TaskRow({ task, done, onDone }: { task: TodayTask; done: boolean; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function complete() {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/pending/tasks/complete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ taskId: task.id }),
      });
      if (response.ok) {
        onDone();
        window.dispatchEvent(new Event(PENDING_REVIEWED_EVENT));
        return;
      }
      const data = (await response.json().catch(() => null)) as { error?: string } | null;
      setError(data?.error ?? "完了にできませんでした。");
    } catch {
      setError("通信できませんでした。結果が分からないので、画面を開き直して確かめてください。");
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className="flex items-center gap-2 border-b border-border py-1.5 pl-2 pr-4 last:border-b-0 md:pl-5 md:pr-7">
      <button
        type="button"
        onClick={() => void complete()}
        disabled={busy || done}
        aria-label={done ? `「${task.title}」は完了しました` : `「${task.title}」を完了にする`}
        className="grid size-11 shrink-0 place-items-center rounded-full focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
      >
        <span className={cn("grid size-6 place-items-center rounded-full border-2", done ? "border-accent bg-accent text-accent-foreground" : "border-muted")}>
          {busy ? <Loader2 className="size-3.5 animate-spin text-muted" aria-hidden="true" /> : done ? <Check className="size-3.5" aria-hidden="true" /> : null}
        </span>
      </button>
      <div className="min-w-0 flex-1">
        <p className={cn("break-words text-sm", done && "text-muted line-through")}>{task.title}</p>
        <p className={cn("text-xs", task.overdue && !done ? "font-semibold text-danger" : "text-muted")}>{done ? "完了しました" : task.note}</p>
        {error && (
          <p role="alert" className="text-xs text-danger">
            {error}
          </p>
        )}
      </div>
    </li>
  );
}

const shortDate = new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric" });
const shortDateTime = new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });

/** 「対応しない」「確認した」。押したら印を残し、行を外してバッジを取り直す。 */
function useDismiss(key: string, onDismissed: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function dismiss() {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/pending/dismiss", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key }) });
      if (response.ok) {
        onDismissed();
        window.dispatchEvent(new Event(PENDING_REVIEWED_EVENT));
        return;
      }
      const data = (await response.json().catch(() => null)) as { error?: string } | null;
      setError(data?.error ?? "保存できませんでした。");
    } catch {
      setError("通信できませんでした。");
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, dismiss };
}

const rowButtonClass =
  "min-h-11 shrink-0 rounded-full border border-border px-3 text-xs disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";

function MailRow({ mail, onDismissed }: { mail: PendingMail; onDismissed: () => void }) {
  const { busy, error, dismiss } = useDismiss(mail.key, onDismissed);
  return (
    <li className="flex flex-wrap items-start gap-x-3 gap-y-2 border-b border-border px-4 py-3 last:border-b-0 sm:flex-nowrap md:px-7">
      <Mail className="mt-0.5 size-4 shrink-0 text-muted" aria-hidden="true" />
      <Link
        href={`/mail/${encodeURIComponent(mail.id)}?back=/pending`}
        className="min-w-0 flex-1 basis-[calc(100%-1.75rem)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent sm:basis-0"
      >
        <p className="break-words text-sm font-bold">{mail.title}</p>
        {mail.todos.length > 0 && (
          <div className="mt-1.5 rounded-[10px] bg-accent-surface px-2.5 py-2">
            <p className="text-[0.6875rem] font-bold text-accent">やること</p>
            <ul className="text-[0.8125rem]">
              {mail.todos.map((todo) => (
                <li key={todo} className="break-words">
                  {todo}
                </li>
              ))}
            </ul>
            {mail.more > 0 && <p className="text-xs text-muted">ほか{mail.more}件</p>}
          </div>
        )}
        <p className="mt-1.5 line-clamp-3 break-words text-xs">{mail.summary}</p>
        {mail.originalSubject && <p className="mt-1 truncate text-[0.6875rem] text-muted">元の件名: {mail.originalSubject}</p>}
        <p className="mt-1 flex flex-wrap items-center gap-1 text-xs text-muted">
          {mail.labels.map((label) => (
            <span key={label} className="rounded-full bg-background px-2 py-px">
              {label}
            </span>
          ))}
          {mail.receivedAt !== null && <span>{shortDate.format(new Date(mail.receivedAt))} 受信</span>}
        </p>
        {error && (
          <p role="alert" className="text-xs text-danger">
            {error}
          </p>
        )}
      </Link>
      {/* スマホは本文の下に置き、本文を幅いっぱいに使う */}
      <button
        type="button"
        onClick={() => void dismiss()}
        disabled={busy}
        className={cn(rowButtonClass, "ml-7 sm:ml-0")}
        aria-label={`「${mail.title}」は対応しない`}
      >
        {busy ? <Loader2 className="size-3.5 animate-spin" aria-hidden="true" /> : "対応しない"}
      </button>
    </li>
  );
}

function FailureRow({ failure, onDismissed }: { failure: PendingFailure; onDismissed: () => void }) {
  const { busy, error, dismiss } = useDismiss(failure.key, onDismissed);
  return (
    <li className="flex items-center gap-3 border-b border-border py-2 pl-4 pr-4 last:border-b-0 md:pl-7 md:pr-7">
      <AlertTriangle className="size-4 shrink-0 text-danger" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <p className="break-words text-sm">{failure.title}</p>
        <p className="text-xs font-semibold text-danger">
          {failure.note}
          <span className="ml-3 font-normal text-muted">{shortDateTime.format(new Date(failure.at))}</span>
        </p>
        {failure.link && (
          <Link href={failure.link.href} className={cn("text-xs", linkClass)}>
            {failure.link.label}
          </Link>
        )}
        {error && (
          <p role="alert" className="text-xs text-danger">
            {error}
          </p>
        )}
      </div>
      <button type="button" onClick={() => void dismiss()} disabled={busy} className={rowButtonClass} aria-label={`「${failure.title}」を確認した`}>
        {busy ? <Loader2 className="size-3.5 animate-spin" aria-hidden="true" /> : "確認した"}
      </button>
    </li>
  );
}
