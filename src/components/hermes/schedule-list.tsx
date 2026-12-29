"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { boxClass, ChoiceSelect, WeekdayInput } from "@/components/hermes/field-inputs";
import { dateTimeLabel, SCHEDULE_LIMIT, SCHEDULE_PROMPT_MAX, SCHEDULE_TITLE_MAX, TIME_OPTIONS } from "@/lib/hermes/schedule-core";
import type { ScheduleView } from "@/lib/hermes/schedule-view";
import { cn } from "@/lib/utils";

/**
 * 定期実行の一覧（#1363）。オン／オフ・編集（下から出るシート）・今すぐ実行・削除（確認あり）。
 * 追加はチャットで頼んで確認カードから行う。
 */

const BUTTON = "rounded-lg border border-border px-3 py-1.5 text-[0.8125rem] disabled:opacity-45";

export function ScheduleList({ initial }: { initial: ScheduleView[] }) {
  const [rows, setRows] = useState(initial);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [editing, setEditing] = useState<ScheduleView | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);

  async function call(id: string, init: RequestInit, path = ""): Promise<boolean> {
    setBusy(id);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(`/api/hermes/schedules/${encodeURIComponent(id)}${path}`, { ...init, headers: { "Content-Type": "application/json" } });
      const data = (await response.json().catch(() => null)) as { schedules?: ScheduleView[]; error?: string } | null;
      if (data?.schedules) setRows(data.schedules);
      if (!response.ok) setError(data?.error ?? "操作できませんでした。");
      return response.ok;
    } catch {
      setError("通信できませんでした。画面を開き直して状態を確かめてください。");
      return false;
    } finally {
      setBusy(null);
    }
  }

  async function runNow(id: string) {
    if (await call(id, { method: "POST" }, "/run")) setNotice("実行を始めました。終わると通知でお知らせします。");
  }

  return (
    <>
      <p className="text-xs leading-relaxed text-muted">
        追加はチャットで「毎週金曜の夕方に…」と頼んでください（{SCHEDULE_LIMIT}件まで）。
      </p>
      {error && (
        <p role="alert" className="rounded-lg bg-danger-surface px-3 py-2 text-xs text-danger">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="rounded-lg bg-fair-surface px-3 py-2 text-xs text-fair">
          {notice}
        </p>
      )}
      {rows.length === 0 && <p className="py-6 text-center text-sm text-muted">定期実行はまだありません。</p>}

      {rows.map((row) => (
        <section key={row.id} aria-label={row.title} className="rounded-2xl border border-border bg-surface px-3.5 py-3">
          <div className="flex items-center justify-between gap-3">
            <h2 className={cn("min-w-0 break-words text-[0.9375rem] font-bold", !row.enabled && "text-muted")}>{row.title}</h2>
            <button
              type="button"
              role="switch"
              aria-checked={row.enabled}
              aria-label={`${row.title}を有効にする`}
              disabled={busy !== null}
              onClick={() => void call(row.id, { method: "PATCH", body: JSON.stringify({ enabled: !row.enabled }) })}
              className={cn("flex h-6 w-11 shrink-0 rounded-full p-0.5 transition-colors disabled:opacity-45", row.enabled ? "justify-end bg-accent" : "justify-start bg-border")}
            >
              <span className="size-5 rounded-full bg-white" />
            </button>
          </div>
          <p className="mt-1 flex flex-wrap justify-between gap-x-4 text-xs text-muted">
            <span>{row.rule}</span>
            <span>{row.nextRunAt ? `次回 ${dateTimeLabel(new Date(row.nextRunAt))}` : "停止中"}</span>
          </p>
          <LastRun row={row} />
          <div className="mt-2.5 flex flex-wrap gap-2">
            <button type="button" className={BUTTON} disabled={busy !== null} onClick={() => setEditing(row)}>
              編集
            </button>
            <button type="button" className={BUTTON} disabled={busy !== null || row.lastStatus === "running"} onClick={() => void runNow(row.id)}>
              {busy === row.id ? "処理しています…" : "今すぐ実行"}
            </button>
            {confirming === row.id ? (
              <>
                <button
                  type="button"
                  className={cn(BUTTON, "border-red-600 bg-red-600 text-white")}
                  disabled={busy !== null}
                  onClick={() => void call(row.id, { method: "DELETE" }).then(() => setConfirming(null))}
                >
                  削除する
                </button>
                <button type="button" className={BUTTON} onClick={() => setConfirming(null)}>
                  やめる
                </button>
              </>
            ) : (
              <button type="button" className={cn(BUTTON, "text-danger")} disabled={busy !== null} onClick={() => setConfirming(row.id)}>
                削除
              </button>
            )}
          </div>
        </section>
      ))}

      {rows.length < SCHEDULE_LIMIT && (
        <Link href="/chat" className="rounded-lg border border-border bg-surface px-4 py-2 text-center text-sm">
          ＋ チャットで追加する
        </Link>
      )}

      {editing && (
        <EditSheet
          row={editing}
          onClose={() => setEditing(null)}
          onSave={(change) => call(editing.id, { method: "PATCH", body: JSON.stringify(change) })}
          error={error}
        />
      )}
    </>
  );
}

function LastRun({ row }: { row: ScheduleView }) {
  if (!row.lastStatus) return <p className="mt-1.5 text-xs text-muted">まだ実行していません</p>;
  const at = row.lastRunAt ? ` ${dateTimeLabel(new Date(row.lastRunAt))}` : "";
  return (
    <p className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
      <span className={row.lastStatus === "failed" ? "text-danger" : row.lastStatus === "done" ? "text-fair" : "text-muted"}>
        ● 前回{at} {row.lastStatus === "failed" ? `失敗（${row.lastError ?? "理由は分かりません"}）` : row.lastStatus === "done" ? "成功" : "実行中"}
      </span>
      {row.lastSessionId && (
        <Link href={`/chat?session=${encodeURIComponent(row.lastSessionId)}`} prefetch={false} className="text-accent underline">
          {row.lastStatus === "running" ? "会話を開く" : "結果を開く"}
        </Link>
      )}
    </p>
  );
}

function EditSheet({
  row,
  onClose,
  onSave,
  error,
}: {
  row: ScheduleView;
  onClose: () => void;
  onSave: (change: { title: string; days: string; time: string; prompt: string }) => Promise<boolean>;
  error: string | null;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [title, setTitle] = useState(row.title);
  const [days, setDays] = useState(row.days);
  const [time, setTime] = useState(row.time);
  const [prompt, setPrompt] = useState(row.prompt);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  async function save() {
    setSaving(true);
    const ok = await onSave({ title, days, time, prompt });
    setSaving(false);
    if (ok) ref.current?.close();
  }

  return (
    <dialog
      ref={ref}
      aria-label="定期実行の編集"
      onClose={onClose}
      onClick={(e) => e.target === e.currentTarget && ref.current?.close()}
      className="fixed inset-x-0 bottom-[var(--keyboard-inset)] top-auto m-0 mx-auto max-h-[min(85dvh,calc(var(--app-height)-1rem))] w-full max-w-[560px] overflow-y-auto rounded-t-[18px] border border-border bg-surface p-0 text-foreground backdrop:bg-black/55 md:inset-y-0 md:my-auto md:h-fit md:rounded-[18px]"
    >
      <div className="flex flex-col gap-3 px-4 pb-[calc(1.25rem+var(--app-bottom-inset))] pt-3 text-sm">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-[0.9375rem] font-bold">定期実行の編集</h2>
          <button type="button" onClick={() => ref.current?.close()} aria-label="閉じる" className="rounded-md px-2 py-1 text-lg leading-none text-muted hover:bg-rail-active">
            ✕
          </button>
        </div>
        <label className="flex flex-col gap-1">
          <span className="text-xs text-muted">名前</span>
          <input className={boxClass()} value={title} maxLength={SCHEDULE_TITLE_MAX} onChange={(e) => setTitle(e.target.value)} />
        </label>
        <div className="flex flex-col gap-1">
          <span className="text-xs text-muted">曜日</span>
          <WeekdayInput label="曜日" value={days} onChange={setDays} />
        </div>
        <div className="flex flex-col gap-1">
          <span className="text-xs text-muted">時刻</span>
          <ChoiceSelect label="時刻" value={time} onChange={setTime} options={TIME_OPTIONS.map((value) => ({ value, label: value }))} emptyLabel={null} allowOther={false} />
        </div>
        <label className="flex flex-col gap-1">
          <span className="text-xs text-muted">頼む内容</span>
          <textarea rows={5} className={`resize-y ${boxClass()}`} value={prompt} maxLength={SCHEDULE_PROMPT_MAX} onChange={(e) => setPrompt(e.target.value)} />
        </label>
        {error && (
          <p role="alert" className="text-xs text-danger">
            {error}
          </p>
        )}
        <button type="button" onClick={() => void save()} disabled={saving || !days || !title.trim() || !prompt.trim()} className="rounded-lg bg-accent px-4 py-2 text-accent-foreground disabled:opacity-45">
          {saving ? "保存しています…" : "保存する"}
        </button>
      </div>
    </dialog>
  );
}
