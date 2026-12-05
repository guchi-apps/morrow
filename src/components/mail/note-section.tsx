"use client";

import { useCallback, useEffect, useState } from "react";

import type { CardResult } from "@/components/mail/flow-sheet";
import { linkAppUrl } from "@/lib/mail/app-links";
import { LINK_KIND_META, type LinkCandidate } from "@/lib/mail/link-core";
import type { NoteFields, Suggestion } from "@/lib/mail/suggest-core";
import { appendedNote, NOTE_LIMITS } from "@/lib/note/core";
import { cn } from "@/lib/utils";

/**
 * 「移動・予定のメモに残す」のシートの中身（#1435）。書き込み先を選び、内容を直してから保存する。追記が既定。
 * 保存は `/apply`（サーバーが書き込み先と今のメモを読み直す）。置き換えは、ここで見せた今のメモを一緒に送る。
 */

type Props = {
  card: Extract<Suggestion, { kind: "note" }>;
  outcome: CardResult | undefined;
  running: boolean;
  onPatch: (fields: Partial<NoteFields>) => void;
  onRun: (card: Suggestion) => void;
};

type Current = { key: string; note: string } | { key: string; error: string };

const box = "box-border w-full min-w-0 rounded-lg border border-border bg-background px-2.5 py-2 text-sm";

function optionLabel(t: { kind: LinkCandidate["kind"]; title: string; dateText: string | null; time?: string | null }): string {
  const day = t.dateText ? `${Number(t.dateText.slice(5, 7))}/${Number(t.dateText.slice(8, 10))}` : "";
  return [`${LINK_KIND_META[t.kind].icon} ${t.title}`, `${day} ${t.time ?? ""}`.trim()].filter(Boolean).join("　");
}

const keyOf = (t: { kind: string; targetId: string }) => `${t.kind}\n${t.targetId}`;

export function NoteSection({ card, outcome, running, onPatch, onRun }: Props) {
  const fields = card.fields;
  const { kind, targetId, calendarId, title, dateText } = fields;
  const key = keyOf(fields);
  const [targets, setTargets] = useState<LinkCandidate[] | null | "failed">(null);
  const [current, setCurrent] = useState<Current | null>(null);
  /** 保存するたびに今のメモを読み直す。 */
  const [reload, setReload] = useState(0);
  const [initialDate] = useState(dateText);

  useEffect(() => {
    let alive = true;
    fetch(`/api/mail/flow/note${initialDate ? `?date=${initialDate}` : ""}`)
      .then((response) => (response.ok ? (response.json() as Promise<{ targets?: LinkCandidate[] }>) : null))
      .then((data) => alive && setTargets(data?.targets ?? "failed"))
      .catch(() => alive && setTargets("failed"));
    return () => {
      alive = false;
    };
  }, [initialDate]);

  const load = useCallback(async (): Promise<Current> => {
    const id = `${kind}\n${targetId}`;
    try {
      const response = await fetch("/api/mail/flow/note", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind, targetId, calendarId, title }),
      });
      const data = (await response.json().catch(() => null)) as { note?: string; error?: string } | null;
      if (response.ok && typeof data?.note === "string") return { key: id, note: data.note };
      return { key: id, error: data?.error ?? "今のメモを読めませんでした。" };
    } catch {
      return { key: id, error: "通信できませんでした。" };
    }
  }, [kind, targetId, calendarId, title]);

  const done = outcome?.done === true;
  useEffect(() => {
    let alive = true;
    void load().then((next) => alive && setCurrent(next));
    return () => {
      alive = false;
    };
  }, [load, reload, done]);

  const shown = current?.key === key ? current : null;
  const note = shown && "note" in shown ? shown.note : null;
  const replace = fields.mode === "replace";
  const length = replace ? fields.text.length : note === null ? fields.text.length : appendedNote(note, fields.text).length;
  const limit = NOTE_LIMITS[kind];
  const list = Array.isArray(targets) ? targets : [];
  const listed = list.some((t) => keyOf(t) === key);

  return (
    <div className="flex flex-col gap-3">
      <label className="flex min-w-0 flex-col gap-1 text-[0.6875rem] text-muted">
        書き込み先（変更できます）
        <select
          className={cn(box, "h-10 appearance-none")}
          value={key}
          disabled={running}
          onChange={(e) => {
            const next = list.find((t) => keyOf(t) === e.target.value);
            if (next && next.kind !== "task") onPatch({ kind: next.kind, targetId: next.targetId, calendarId: next.calendarId, title: next.title, dateText: next.dateText, baseNote: undefined });
          }}
        >
          {!listed && <option value={key}>{optionLabel(fields)}</option>}
          {list.map((t) => (
            <option key={keyOf(t)} value={keyOf(t)}>
              {optionLabel(t)}
            </option>
          ))}
        </select>
        {targets === "failed" && <span className="text-danger">ほかの予定・移動の一覧は取得できませんでした。</span>}
      </label>

      <div role="radiogroup" aria-label="保存の仕方" className="grid grid-cols-2 gap-1 rounded-[10px] border border-border bg-background p-1">
        {(["append", "replace"] as const).map((mode) => (
          <button
            key={mode}
            type="button"
            role="radio"
            aria-checked={fields.mode === mode}
            disabled={running}
            onClick={() => onPatch({ mode })}
            className={cn("rounded-lg px-2 py-1.5 text-xs font-bold", fields.mode === mode ? "bg-accent text-accent-foreground" : "text-muted")}
          >
            {mode === "append" ? "追記する" : "置き換える"}
          </button>
        ))}
      </div>

      <div className="flex flex-col gap-1 text-[0.6875rem] text-muted">
        今のメモ（{replace ? "置き換えると消えます" : "残ります"}）
        <div className="max-h-32 overflow-y-auto whitespace-pre-wrap break-words rounded-lg border border-dashed border-border px-2.5 py-2 text-sm">
          {shown === null ? "読み込んでいます…" : "error" in shown ? <span className="text-danger">{shown.error}</span> : shown.note === "" ? "（メモはありません）" : shown.note}
        </div>
        {shown && "error" in shown && (
          <button type="button" onClick={() => { setCurrent(null); setReload((n) => n + 1); }} className="self-start text-accent hover:underline">
            ↻ もう一度読み込む
          </button>
        )}
      </div>

      <label className="flex min-w-0 flex-col gap-1 text-[0.6875rem] text-muted">
        {replace ? "置き換えた後のメモ（編集できます）" : "追記する内容（編集できます）"}
        <textarea rows={5} className={box} value={fields.text} disabled={running} onChange={(e) => onPatch({ text: e.target.value })} />
      </label>
      {replace && note !== null && note !== "" && !fields.text.includes(note) && (
        <button type="button" disabled={running} onClick={() => onPatch({ text: appendedNote(note, fields.text) })} className="-mt-2 self-start text-xs text-accent hover:underline">
          今のメモを入力欄に入れて直す
        </button>
      )}
      {length > limit && <p className="-mt-2 text-xs text-danger">{limit}字までです（いま{length}字）。</p>}

      <button
        type="button"
        disabled={running || done || fields.text.trim() === "" || length > limit || (replace && note === null)}
        onClick={() => onRun({ ...card, fields: { ...fields, ...(replace ? { baseNote: note ?? "" } : {}) } })}
        className="rounded-[10px] bg-accent px-3 py-2.5 text-sm font-bold text-accent-foreground transition-opacity disabled:opacity-50"
      >
        {running ? "保存しています…" : done ? "保存済み" : replace ? "この内容に置き換える" : "メモに追記する"}
      </button>
      {done && (
        <a href={linkAppUrl(kind, dateText)} target="_blank" rel="noopener noreferrer" className="text-center text-xs text-accent hover:underline">
          カレンダーを開く ↗
        </a>
      )}
    </div>
  );
}
