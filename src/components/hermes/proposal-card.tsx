"use client";

import { useState } from "react";

import { PENDING_REVIEWED_EVENT } from "@/components/chat/memory-pending-badge";
import { boxClass, ChoiceSelect, DateInput, NumberInput, RemoteSelect, WeekdayInput } from "@/components/hermes/field-inputs";
import { RepoSelect } from "@/components/hermes/repo-select";
import { controlFor, isFoldedField, normalizeNumberInput, optionLabel } from "@/lib/hermes/field-input-core";
import { isNoteTool, ISSUE_OWNER, needsDeletePreview, type FieldValue, type FieldView, type ProposalView } from "@/lib/hermes/proposal-core";
import { linkTargetLabel } from "@/lib/mail/link-core";
import { applyArchiveToListSnapshots } from "@/lib/mail/list-snapshot";
import { cleanNote, diffNoteLines } from "@/lib/note/core";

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

function remaining(expiresAt: string): string {
  const minutes = Math.max(0, Math.round((new Date(expiresAt).getTime() - Date.now()) / 60_000));
  return `あと${minutes}分`;
}

function show(field: FieldView): string {
  if (field.value === null) return "";
  if (typeof field.value === "boolean") return field.value ? "はい" : "いいえ";
  return String(field.value);
}

/** 入力欄に入れる値（`show()` と違い、はい／いいえも元の値のまま持つ）。 */
function raw(field: FieldView): string {
  return field.value === null ? "" : String(field.value);
}

/** 読み取れなかった欄の案内。部品に合わせて言い方を変える。 */
function needsCheckText(field: FieldView, tool: string): string {
  if (field.kind === "date") return "カレンダーから選んでください";
  if (field.kind === "weekdays") return "曜日を選んでください";
  if (field.kind === "time") return "30分刻みの時刻を選んでください";
  const type = controlFor(field, tool).type;
  return field.kind === "repo" || type === "select" || type === "paymentMethod" ? "読み取れませんでした。選んでください" : "読み取れませんでした。入力してください";
}

type ControlProps = {
  field: FieldView;
  tool: string;
  edit: FieldValue | undefined;
  disabled: boolean;
  onChange: (next: FieldValue) => void;
};

/** 項目に合わせた入力部品（#1326）。 */
function FieldControlView({ field, tool, edit, disabled, onChange }: ControlProps) {
  const value = edit === undefined ? raw(field) : edit === null ? "" : String(edit);
  const warn = field.needsCheck && value === "";
  const common = { label: field.label, value, disabled, warn };

  if (field.kind === "repo") {
    return (
      <div className="flex flex-col gap-1 sm:flex-row sm:items-start">
        <span className="shrink-0 text-xs text-muted sm:py-2">{ISSUE_OWNER}/</span>
        <RepoSelect {...common} onChange={onChange} />
      </div>
    );
  }
  if (field.kind === "multiline") {
    return <textarea aria-label={field.label} rows={7} disabled={disabled} className={`resize-y ${boxClass(warn)}`} value={value} onChange={(e) => onChange(e.target.value)} />;
  }

  const control = controlFor(field, tool);
  switch (control.type) {
    case "date":
      return <DateInput {...common} onChange={onChange} />;
    case "weekdays":
      return <WeekdayInput {...common} onChange={onChange} />;
    case "number":
      return <NumberInput {...common} decimal={control.decimal} yen={control.yen} onChange={onChange} />;
    case "select":
      return (
        <ChoiceSelect
          {...common}
          options={control.options}
          emptyLabel={control.emptyLabel}
          allowOther={control.allowOther}
          otherPlaceholder="3文字の通貨コード"
          // はい／いいえは真偽値で送る（文字列だとサーバーが読めない）
          onChange={(next) => onChange(control.boolean && next !== "" ? next === "true" : next)}
        />
      );
    case "paymentMethod":
      return <RemoteSelect {...common} url="/api/hermes/payment-methods" field="methods" placeholder="支払い方法を選ぶ" inputPlaceholder="支払い方法を入力" onChange={onChange} />;
    default:
      return (
        <input
          aria-label={field.label}
          className={boxClass(warn)}
          value={value}
          disabled={disabled}
          placeholder={warn ? "要確認" : field.kind === "labels" ? "空欄なら 70.needs-decision" : ""}
          onChange={(e) => onChange(e.target.value)}
        />
      );
  }
}

/** 元メールは直せない識別子なので、idの代わりにメールへのリンクを出す。 */
function MailSource({ id, back }: { id: string; back: string }) {
  if (!id) return <span className="text-xs text-amber-700">特定できません</span>;
  return (
    <a href={`/mail/${encodeURIComponent(id)}?back=${back}`} className="text-accent underline">
      メールを開く
    </a>
  );
}

/** `back` はメールを開いたときの戻り先（`safeMailBack()` が受け付ける値）。 */
type Props = { proposal: ProposalView; onChange?: (next: ProposalView) => void; back?: "/chat" | "/pending" };

export function ProposalCard({ proposal, onChange, back = "/chat" }: Props) {
  const [view, setView] = useState(proposal);
  // 一覧を取り直した画面から新しい内容が来たら、カードも差し替える（直しかけの値は残す。#1433）
  const [source, setSource] = useState(proposal);
  if (source !== proposal) {
    setSource(proposal);
    setView(proposal);
  }
  const [edits, setEdits] = useState<Record<string, FieldValue>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showMore, setShowMore] = useState(false);

  /** 数値の欄は全角・桁区切りを整えてから送る（欄を離れずに「実行」を押しても同じ値になるように）。 */
  function cleanedEdits(): Record<string, FieldValue> {
    const numeric = new Set(view.fields.filter((f) => f.kind === "number" || f.kind === "int").map((f) => f.key));
    return Object.fromEntries(Object.entries(edits).map(([key, value]) => [key, numeric.has(key) && typeof value === "string" ? normalizeNumberInput(value) : value]));
  }

  async function send(action: "execute" | "cancel") {
    setBusy(true);
    setError(null);
    const archiving = action === "execute" && view.tool === "archive_mail" ? (view.mails?.map((mail) => mail.id) ?? []) : null;
    try {
      const response = await fetch(`/api/hermes/proposals/${encodeURIComponent(view.id)}/${action}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(action === "execute" ? { fields: cleanedEdits() } : {}),
      });
      const data = (await response.json().catch(() => null)) as { proposal?: ProposalView | null; error?: string } | null;
      if (data?.proposal) {
        setView(data.proposal);
        onChange?.(data.proposal);
      }
      // サーバーで実行するので、直前のメール一覧の控えはここで直す（#1403）
      if (archiving) applyArchiveToListSnapshots(archiving, data?.proposal?.status === "done");
      if (!response.ok) setError(data?.error ?? "実行できませんでした。");
    } catch {
      if (archiving) applyArchiveToListSnapshots(archiving, false);
      setError("通信できませんでした。結果が分からないので、画面を開き直して状態を確かめてください。");
    } finally {
      setBusy(false);
      // 「確認待ち」の件数バッジを取り直す（#1421）
      window.dispatchEvent(new Event(PENDING_REVIEWED_EVENT));
    }
  }

  // 直した値でボタンの可否を決めるのはサーバー。ここでは「要確認」が残っているかだけを見て押せなくする
  const blocked = view.fields.some((f) => f.needsCheck && (edits[f.key] === undefined || edits[f.key] === ""));
  const live = view.status === "pending";
  // 何を片付けるか見えないあいだは押させない（#1320）
  const unseenMail = view.mails !== null && (view.mails.length === 0 || view.mails.some((mail) => mail.subject === null));
  const issue = view.tool === "create_issue";
  const status = issue && busy && live ? "executing" : view.status;

  // メモの置き換え（#1435）は差分で見せ、入力欄は「内容を直す」を押したときだけ出す
  const noteTool = isNoteTool(view.tool);
  const noteField = noteTool ? view.fields.find((f) => f.key === "text") : undefined;
  const noteNext = noteField ? cleanNote(String(edits.text ?? noteField.value ?? "")) : "";
  const noteLines = noteField && view.noteTarget ? diffNoteLines(view.noteTarget.note, noteNext) : [];
  const listed = view.fields.filter((f) => !(view.preview && !f.editable) && !(noteTool && !showMore && !f.needsCheck));
  // 畳むかは提案の値で決める（入力し始めた欄が移動しないように）
  const shown = listed.filter((f) => !isFoldedField(f, view.tool));
  const folded = listed.filter((f) => isFoldedField(f, view.tool));
  const noSourceMail = view.fields.some((f) => f.key === "gmailMessageId" && f.value === null);

  function fieldList(fields: FieldView[]) {
    return (
      <dl className="mt-2 grid grid-cols-[7em_minmax(0,1fr)] gap-x-2.5 gap-y-1.5">
        {fields.map((f) => (
          <div key={f.key} className="contents">
            <dt className={`text-xs text-muted ${f.editable ? "pt-2.5" : ""}`}>{f.key === "gmailMessageId" ? "元メール" : f.label}</dt>
            <dd className="min-w-0">
              {f.editable ? (
                <>
                  <FieldControlView field={f} tool={view.tool} edit={edits[f.key]} disabled={busy} onChange={(next) => setEdits((prev) => ({ ...prev, [f.key]: next }))} />
                  {f.needsCheck ? (
                    <div className="text-xs text-amber-700">
                      {needsCheckText(f, view.tool)}
                    </div>
                  ) : null}
                </>
              ) : f.key === "gmailMessageId" ? (
                <MailSource id={show(f)} back={back} />
              ) : (
                <span className="break-all">{optionLabel(show(f))}</span>
              )}
            </dd>
          </div>
        ))}
      </dl>
    );
  }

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
      {needsDeletePreview(view.tool) && live && !view.preview ? (
        <p className="mt-2 text-xs text-amber-700">削除する対象を確認できませんでした。実行できないので、頼み直してください。</p>
      ) : null}

      {view.linkTarget && (live || view.status === "unknown") ? (
        <div className="mt-2 rounded-lg border border-border bg-background px-2.5 py-2">
          <span className="text-xs text-muted">紐づけ先</span>
          <br />
          <b className="break-words">
            {linkTargetLabel(view.linkTarget)}
            {view.linkTarget.time ? ` ${view.linkTarget.time}` : ""}
          </b>
        </div>
      ) : null}
      {view.tool === "link_mail" && live && !view.linkTarget ? (
        <p className="mt-2 text-xs text-amber-700">{view.linkError ?? "紐づけ先を確認できませんでした。"}実行できないので、頼み直してください。</p>
      ) : null}

      {view.noteTarget && (live || view.status === "unknown") ? (
        <>
          <p className="mt-1 text-xs text-muted">
            {noteLines.some((line) => line.type === "del") ? "消える行があるので、実行前に確認します" : "今のメモを、次の内容に置き換えます"}
          </p>
          <div className="mt-2 rounded-lg border border-border bg-background px-2.5 py-2">
            {view.noteTarget.title ? <b className="block break-words text-xs text-muted">{view.noteTarget.title}</b> : null}
            <div className="max-h-60 overflow-y-auto whitespace-pre-wrap break-words">
              {noteLines.map((line, index) => (
                <div
                  key={index}
                  className={line.type === "del" ? "text-muted line-through" : line.type === "add" ? "bg-green-100 text-green-900 dark:bg-green-950 dark:text-green-200" : undefined}
                >
                  {line.text || "\u00a0"}
                </div>
              ))}
            </div>
          </div>
          {live ? (
            <button type="button" aria-expanded={showMore} onClick={() => setShowMore((open) => !open)} className="mt-2 text-left text-xs text-muted">
              {showMore ? "▾" : "▸"} 内容を直す
            </button>
          ) : null}
        </>
      ) : null}
      {noteTool && live && !view.noteTarget ? (
        <p className="mt-2 text-xs text-amber-700">{view.noteError ?? "今のメモを確認できませんでした。"}実行できないので、頼み直してください。</p>
      ) : null}

      {view.mails && (live || view.status === "unknown") ? (
        <ul className="mt-2 flex max-h-72 flex-col divide-y divide-border overflow-y-auto rounded-lg border border-border">
          {view.mails.map((mail) => (
            <li key={mail.id} className="px-2.5 py-1.5">
              <a href={`/mail/${encodeURIComponent(mail.id)}?back=${back}`} className="block truncate underline-offset-2 hover:underline">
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

      {live && shown.length > 0 ? fieldList(shown) : null}
      {live && folded.length > 0 ? (
        <>
          <button type="button" aria-expanded={showMore} onClick={() => setShowMore((open) => !open)} className="mt-2 text-left text-xs text-muted">
            {showMore ? "▾" : "▸"} そのほかの項目（{folded.map((f) => f.label).join("・")}）
          </button>
          {showMore ? fieldList(folded) : null}
        </>
      ) : null}
      {live && noSourceMail ? (
        <p className="mt-2 text-xs text-amber-700">元になるメールが特定できないため実行できません。メール本文の画面からチャットを始めて頼み直してください。</p>
      ) : null}

      {view.message ? <p className="mt-2">{view.message}</p> : null}
      {view.link ? (
        <p className="mt-1">
          {/* アプリ内の画面（定期実行の一覧）は同じタブで開く */}
          <a href={view.link.url} {...(view.link.url.startsWith("/") ? {} : { target: "_blank", rel: "noopener noreferrer" })} className="break-all text-accent underline">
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
            disabled={busy || blocked || (noteTool && (!view.noteTarget || noteNext === "")) || (needsDeletePreview(view.tool) && !view.preview) || (view.tool === "link_mail" && !view.linkTarget) || unseenMail}
            onClick={() => send("execute")}
            className={`rounded-lg px-4 py-2 disabled:opacity-45 ${view.danger ? "bg-red-600 text-white" : "bg-accent text-on-accent"}`}
          >
            {view.tool === "create_schedule" ? "定期実行を登録する" : view.danger ? "削除する" : issue ? (busy ? "作成しています…" : "イシューを作成する") : view.tool === "link_mail" ? (busy ? "紐づけています…" : "紐づける") : view.mails ? (busy ? "アーカイブしています…" : "アーカイブする") : noteTool ? (busy ? "置き換えています…" : "置き換える") : "実行"}
          </button>
        ) : null}
        {view.canRetry ? (
          <button type="button" disabled={busy} onClick={() => send("execute")} className="rounded-lg bg-accent px-4 py-2 text-on-accent disabled:opacity-45">
            もう一度実行
          </button>
        ) : null}
        {view.canCancel ? (
          <button type="button" disabled={busy} onClick={() => send("cancel")} className="rounded-lg border border-border px-4 py-2 disabled:opacity-45">
            {view.status === "unknown" ? "確認した（閉じる）" : "やめる"}
          </button>
        ) : null}
      </div>
      {view.tool === "create_schedule" && live ? <p className="mt-2 text-xs text-muted">押すまで登録されません。定期実行では、調べて伝えるだけで予定やタスクは変更しません。</p> : null}
      {issue && live ? <p className="mt-2 text-xs text-muted">押すまでIssueは作成されません。内容はここで直せます。</p> : null}
    </section>
  );
}
