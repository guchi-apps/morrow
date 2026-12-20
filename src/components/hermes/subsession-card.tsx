"use client";

import { GitBranch } from "lucide-react";

import type { SubsessionCardRequest } from "@/lib/subsession/core";

/** 大きなテーマを分けた会話で進めるかの確認カード（#1749）。押さなければ何も起きない。 */
export function SubsessionCard({
  request,
  disabled,
  onStart,
  onDismiss,
}: {
  request: SubsessionCardRequest;
  disabled: boolean;
  onStart: () => void;
  onDismiss: () => void;
}) {
  return (
    <section aria-label="分けた会話で進めるかの確認" className="w-full max-w-[420px] self-start rounded-2xl border border-border bg-surface p-3.5 text-sm">
      <p className="flex items-start gap-1.5 font-semibold">
        <GitBranch className="mt-0.5 size-4 shrink-0 text-accent" aria-hidden="true" />
        <span className="min-w-0 wrap-anywhere">「{request.title}」を分けた会話で進めますか？</span>
      </p>
      <p className="mt-1 text-xs text-muted">長く検討が続きそうな話は、分けておくと後から見返せます。</p>
      <div className="mt-2.5 flex flex-wrap gap-2">
        <button type="button" disabled={disabled} onClick={onStart} className="rounded-[10px] bg-accent px-3.5 py-2 text-sm font-semibold text-on-accent disabled:opacity-60">
          分けた会話で進める
        </button>
        <button type="button" onClick={onDismiss} className="rounded-[10px] border border-border px-3.5 py-2 text-sm">
          このまま話す
        </button>
      </div>
    </section>
  );
}
