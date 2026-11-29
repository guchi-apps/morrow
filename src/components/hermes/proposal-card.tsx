"use client";

import { useState } from "react";

import { RepoSelect } from "@/components/hermes/repo-select";
import { ISSUE_OWNER, type FieldValue, type FieldView, type ProposalView } from "@/lib/hermes/proposal-core";

/**
 * Hermesの提案の確認カード（#748。チャット画面〔#728〕が差し込む）。値を見て、必要なら直して「実行」「やめる」を押す。
 * 実行・取り下げはサーバーが検証し直す。確定したら値は消え、結果の一文だけになる。
 */

const STATUS_LABEL: Record<ProposalView["status"], string> = {
  pending: "承認待ち",
  executing: "実行中",
  done: "実行済み",
  cancelled: "取り下げ",
  expired: "期限切れ",
  failed: "失敗",
  unknown: "結果不明",
};

const TAG: Record<ProposalView["status"], string> = {
  pending: "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300",
  executing: "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300",
  done: "bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-300",
  cancelled: "bg-border text-muted",
  expired: "bg-border text-muted",
  failed: "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300",
  unknown: "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300",
};

const ENUM_LABEL: Record<string, string> = { MONTHLY: "毎月", YEARLY: "毎年", JPY: "円", USD: "ドル" };

function remaining(expiresAt: string): string {
  const minutes = Math.max(0, Math.round((new Date(expiresAt).getTime() - Date.now()) / 60_000));
  return `あと${minutes}分`;
}

function show(field: FieldView): string {
  if (field.value === null) return "";
  if (typeof field.value === "boolean") return field.value ? "はい" : "いいえ";
  return String(field.value);
}

type Props = { proposal: ProposalView; onChange?: (next: ProposalView) => void };

export function ProposalCard({ proposal, onChange }: Props) {
  const [view, setView] = useState(proposal);
  const [edits, setEdits] = useState<Record<string, FieldValue>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send(action: "execute" | "cancel") {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/api/hermes/proposals/${encodeURIComponent(view.id)}/${action}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(action === "execute" ? { fields: edits } : {}),
      });
      const data = (await response.json().catch(() => null)) as { proposal?: ProposalView | null; error?: string } | null;
      if (data?.proposal) {
        setView(data.proposal);
        onChange?.(data.proposal);
      }
      if (!response.ok) setError(data?.error ?? "実行できませんでした。");
    } catch {
      setError("通信できませんでした。結果が分からないので、画面を開き直して状態を確かめてください。");
    } finally {
      setBusy(false);
    }
  }

  // 直した値でボタンの可否を決めるのはサーバー。ここでは「要確認」が残っているかだけを見て押せなくする
  const blocked = view.fields.some((f) => f.needsCheck && (edits[f.key] === undefined || edits[f.key] === ""));
  const live = view.status === "pending";
  // 何を片付けるか見えないあいだは押させない（#1320）
  const unseenMail = view.mails !== null && (view.mails.length === 0 || view.mails.some((mail) => mail.subject === null));
  const issue = view.tool === "create_issue";
  const status = issue && busy && live ? "executing" : view.status;

  return (
    <section className="max-w-[560px] rounded-2xl border border-border bg-surface p-3.5 text-sm">
      <div className="flex flex-wrap items-center gap-2 font-semibold">
        <span>{view.label}</span>
        <span className={`rounded-full px-2 py-px text-xs font-normal ${TAG[status]}`}>{STATUS_LABEL[status]}</span>
        {live ? <span className="rounded-full bg-border px-2 py-px text-xs font-normal text-muted">{remaining(view.expiresAt)}</span> : null}
      </div>

      {view.summary && live ? <p className="mt-1 text-xs text-muted">{view.summary}</p> : null}

      {view.preview && (live || view.status === "unknown") ? (
        <div className="mt-2 rounded-lg bg-red-50 px-2.5 py-2 dark:bg-red-950">
          <b>{view.preview.title}</b>
          <br />
          {[view.preview.when, view.preview.calendar].filter(Boolean).join(" ／ ")}
          <div className="text-xs text-muted">Morrowが削除前に実物を確認した内容です（削除はしていません）</div>
        </div>
      ) : null}
      {view.tool === "delete_event" && live && !view.preview ? (
        <p className="mt-2 text-xs text-amber-700">消える予定を確認できませんでした。実行できないので、頼み直してください。</p>
      ) : null}

      {view.mails && (live || view.status === "unknown") ? (
        <ul className="mt-2 flex max-h-72 flex-col divide-y divide-border overflow-y-auto rounded-lg border border-border">
          {view.mails.map((mail) => (
            <li key={mail.id} className="px-2.5 py-1.5">
              <a href={`/mail/${encodeURIComponent(mail.id)}?back=/chat`} className="block truncate underline-offset-2 hover:underline">
                {mail.subject ?? "件名を取得できませんでした"}
              </a>
              {mail.from ? <span className="block truncate text-xs text-muted">{mail.from}</span> : null}
            </li>
          ))}
        </ul>
      ) : null}
      {live && view.mails?.some((mail) => mail.subject === null) ? (
        <p className="mt-2 text-xs text-amber-700">対象を確認できないメールがあるため実行できません。画面を開き直すか、頼み直してください。</p>
      ) : null}
      {live && view.mails?.length === 0 ? <p className="mt-2 text-xs text-amber-700">対象のメールを読み取れませんでした。頼み直してください。</p> : null}

      {live && view.fields.length > 0 ? (
        <dl className="mt-2 grid grid-cols-[7em_minmax(0,1fr)] gap-x-2.5 gap-y-1">
          {view.fields
            .filter((f) => !(view.preview && !f.editable))
            .map((f) => (
              <div key={f.key} className="contents">
                <dt className="text-xs text-muted">{f.label}</dt>
                <dd>
                  {f.editable ? (
                    <>
                      <div className={f.kind === "repo" ? "flex flex-col gap-1 sm:flex-row sm:items-start" : "flex items-center gap-1"}>
                        {f.kind === "repo" ? <span className="shrink-0 text-xs text-muted sm:py-2">{ISSUE_OWNER}/</span> : null}
                        {f.kind === "repo" ? (
                          <RepoSelect
                            label={f.label}
                            value={String(edits[f.key] ?? show(f))}
                            disabled={busy}
                            warn={f.needsCheck && !edits[f.key]}
                            onChange={(next) => setEdits((prev) => ({ ...prev, [f.key]: next }))}
                          />
                        ) : f.kind === "multiline" ? (
                          <textarea
                            aria-label={f.label}
                            rows={7}
                            className="w-full resize-y rounded-md border border-border bg-background px-2 py-1"
                            defaultValue={show(f)}
                            onChange={(e) => setEdits((prev) => ({ ...prev, [f.key]: e.target.value }))}
                          />
                        ) : (
                          <input
                            aria-label={f.label}
                            className={`w-full min-w-0 rounded-md border px-2 py-1 ${f.needsCheck ? "border-amber-500 bg-amber-50 dark:bg-amber-950" : "border-border bg-background"}`}
                            defaultValue={show(f)}
                            placeholder={f.needsCheck ? "要確認" : f.kind === "labels" ? "空欄なら 70.needs-decision" : ""}
                            onChange={(e) => setEdits((prev) => ({ ...prev, [f.key]: e.target.value }))}
                          />
                        )}
                      </div>
                      {f.needsCheck ? <div className="text-xs text-amber-700">{f.kind === "repo" ? "読み取れませんでした。選んでください" : "読み取れませんでした。入力してください"}</div> : null}
                    </>
                  ) : (
                    <span className="break-all">{ENUM_LABEL[show(f)] ?? show(f)}</span>
                  )}
                </dd>
              </div>
            ))}
        </dl>
      ) : null}

      {view.message ? <p className="mt-2">{view.message}</p> : null}
      {view.link ? (
        <p className="mt-1">
          <a href={view.link.url} target="_blank" rel="noopener noreferrer" className="break-all text-accent underline">
            {view.link.label}
          </a>
        </p>
      ) : null}
      {view.reason ? <p className="mt-1 text-xs text-muted">理由: {view.reason}</p> : null}
      {error ? <p className="mt-2 text-xs text-red-700" role="alert">{error}</p> : null}

      <div className="mt-2.5 flex flex-wrap gap-2">
        {live ? (
          <button
            type="button"
            disabled={busy || blocked || (view.tool === "delete_event" && !view.preview) || unseenMail}
            onClick={() => send("execute")}
            className={`rounded-lg px-4 py-2 text-white disabled:opacity-45 ${view.danger ? "bg-red-600" : "bg-accent"}`}
          >
            {view.danger ? "削除する" : issue ? (busy ? "作成しています…" : "イシューを作成する") : view.mails ? (busy ? "アーカイブしています…" : "アーカイブする") : "実行"}
          </button>
        ) : null}
        {view.canRetry ? (
          <button type="button" disabled={busy} onClick={() => send("execute")} className="rounded-lg bg-accent px-4 py-2 text-white disabled:opacity-45">
            もう一度実行
          </button>
        ) : null}
        {view.canCancel ? (
          <button type="button" disabled={busy} onClick={() => send("cancel")} className="rounded-lg border border-border px-4 py-2 disabled:opacity-45">
            {view.status === "unknown" ? "確認した（閉じる）" : "やめる"}
          </button>
        ) : null}
      </div>
      {issue && live ? <p className="mt-2 text-xs text-muted">押すまでIssueは作成されません。内容はここで直せます。</p> : null}
    </section>
  );
}
