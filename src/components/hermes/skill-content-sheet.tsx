"use client";

import { Loader2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { ChatMarkdown } from "@/components/hermes/chat-markdown";
import { stripFrontmatter, type InstalledSkill, type InstalledSkillContent } from "@/lib/hermes/skill-core";

type State = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; body: InstalledSkillContent };

const VIEWS = [
  { key: "rendered", label: "表示" },
  { key: "source", label: "原文" },
] as const;

function updatedLabel(updatedAt: number | null): string {
  if (updatedAt === null) return "SKILL.md";
  const at = new Date(updatedAt).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", year: "numeric", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
  return `最終更新 ${at}・SKILL.md`;
}

/** 登録済みスキルの本文を読むシート（#1742）。閲覧だけ。開くたびにその1件を読み直す。 */
export function SkillContentSheet({ skill, onClose }: { skill: InstalledSkill; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [state, setState] = useState<State>({ status: "loading" });
  const [view, setView] = useState<(typeof VIEWS)[number]["key"]>("rendered");

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch(`/api/hermes/skills/installed/${encodeURIComponent(skill.name)}`, { cache: "no-store", signal: controller.signal });
        const data = (await response.json().catch(() => null)) as (InstalledSkillContent & { error?: string }) | null;
        if (response.ok && typeof data?.content === "string") setState({ status: "ready", body: data });
        else setState({ status: "error", message: data?.error ?? "本文を取得できませんでした。" });
      } catch {
        if (!controller.signal.aborted) setState({ status: "error", message: "通信できませんでした。" });
      }
    }
    void load();
    return () => controller.abort();
  }, [skill.name]);

  return (
    <dialog
      ref={ref}
      aria-label={`${skill.name}の本文`}
      // 本文はオフライン用の控えに残さない（iOSの殻）
      data-snapshot-pending=""
      onClose={onClose}
      onClick={(event) => event.target === event.currentTarget && ref.current?.close()}
      className="fixed inset-x-0 bottom-[var(--keyboard-inset)] top-auto m-0 mx-auto h-[min(85dvh,calc(var(--app-height)-1rem))] max-h-[min(85dvh,calc(var(--app-height)-1rem))] w-full max-w-[640px] overflow-hidden rounded-t-[18px] border border-border bg-surface p-0 text-foreground backdrop:bg-black/55 md:inset-y-0 md:my-auto md:rounded-[18px]"
    >
      <div className="flex h-full flex-col">
        <div className="flex items-start justify-between gap-2 border-b border-border px-4 pb-2.5 pt-3">
          <div className="min-w-0">
            <h2 className="break-words text-[0.9375rem] font-bold">{skill.name}</h2>
            <p className="text-[0.6875rem] text-muted">{updatedLabel(state.status === "ready" ? state.body.updatedAt : skill.updatedAt)}</p>
          </div>
          <button type="button" onClick={() => ref.current?.close()} aria-label="閉じる" className="rounded-md px-2 py-1 text-lg leading-none text-muted hover:bg-rail-active">
            ✕
          </button>
        </div>

        <div role="group" aria-label="表示の切り替え" className="mx-4 mt-2.5 flex gap-1 rounded-[10px] bg-background p-[3px]">
          {VIEWS.map((item) => (
            <button
              key={item.key}
              type="button"
              aria-pressed={view === item.key}
              onClick={() => setView(item.key)}
              className={`flex-1 rounded-lg py-1 text-xs ${view === item.key ? "bg-surface font-semibold" : "text-muted"}`}
            >
              {item.label}
            </button>
          ))}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-[calc(1.25rem+var(--app-bottom-inset))] pt-3 text-sm">
          {state.status === "loading" && (
            <p role="status" className="flex items-center gap-1.5 text-xs text-muted">
              <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
              本文を読み込んでいます
            </p>
          )}
          {state.status === "error" && (
            <p role="alert" className="text-xs text-red-500">
              {state.message}（閉じて開き直すと取り直します）
            </p>
          )}
          {state.status === "ready" && (
            <div className="flex flex-col gap-3">
              {state.body.truncated && <p className="rounded-lg bg-amber-500/15 px-2.5 py-2 text-xs">長いため、途中までを表示しています。</p>}
              {view === "rendered" ? (
                <>
                  {skill.description && <p className="rounded-lg bg-background px-2.5 py-2 text-xs text-muted">{skill.description}</p>}
                  <ChatMarkdown text={stripFrontmatter(state.body.content)} />
                </>
              ) : (
                <pre className="whitespace-pre-wrap break-words rounded-lg bg-background px-3 py-2 text-xs">{state.body.content}</pre>
              )}
            </div>
          )}
        </div>
      </div>
    </dialog>
  );
}
