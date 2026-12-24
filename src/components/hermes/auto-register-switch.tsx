"use client";

import { useState } from "react";

import { Explain } from "@/components/ui/explain";
import { cn } from "@/lib/utils";

/**
 * 記憶・スキルの案の自動登録のオン・オフ（#1362）。記憶とスキルの画面の両方に出し、どちらも同じ1つの設定を切り替える。
 * 切り替えるとすぐ保存し、失敗したら戻す。
 */
export function AutoRegisterSwitch({ initialEnabled }: { initialEnabled: boolean }) {
  const [enabled, setEnabled] = useState(initialEnabled);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function toggle() {
    const next = !enabled;
    setEnabled(next);
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/settings/hermes-auto-register", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: next }),
      });
      if (!response.ok) throw new Error("保存できませんでした。");
    } catch (e) {
      setEnabled(!next);
      setError(e instanceof Error ? e.message : "保存できませんでした。");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center gap-3 rounded-xl border border-border bg-surface px-4 py-3">
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium">記憶・スキルを自動で登録する</span>
          <span className="mt-0.5 block text-xs leading-relaxed text-muted">
            {enabled
              ? "確認に通る案はそのまま登録し、通知でお知らせします。"
              : "すべての案が確認待ちに残り、承認するまで登録されません。"}
          </span>
          {enabled ? (
            <Explain label="確認待ちに残るもの" className="mt-1">
              個人情報らしき文字列・指示文らしき文・削除・最初から入っているスキルの変更・スキルの付属ファイル（スクリプトなど）。
            </Explain>
          ) : null}
        </span>
        <button
          type="button"
          role="switch"
          aria-checked={enabled}
          aria-label="記憶・スキルを自動で登録する"
          disabled={busy}
          onClick={toggle}
          className={cn(
            "relative h-6 w-[42px] shrink-0 rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
            enabled ? "bg-accent" : "bg-border",
          )}
        >
          <span
            aria-hidden="true"
            className={cn(
              "absolute left-[3px] top-[3px] size-[18px] rounded-full bg-white shadow transition-transform",
              enabled && "translate-x-[18px]",
            )}
          />
        </button>
      </div>
      {error && (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
