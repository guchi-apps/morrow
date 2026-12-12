"use client";

import { useRef, useState } from "react";

import { PALETTES, type PaletteId } from "@/lib/palette";
import { cn } from "@/lib/utils";

/** 配色の選択（#1634）。押した時点で画面の色を替えて保存し、保存できなければ戻す。 */
export function PaletteCard({ initialPalette }: { initialPalette: PaletteId }) {
  const [selected, setSelected] = useState(initialPalette);
  const [error, setError] = useState<string | null>(null);
  // 保存済みの配色と、保存の順番待ち。続けて押しても、最後に押した配色がCookieに残るように直列で送る
  const saved = useRef(initialPalette);
  const latest = useRef(initialPalette);
  const queue = useRef(Promise.resolve());

  function apply(palette: PaletteId) {
    setSelected(palette);
    document.documentElement.setAttribute("data-palette", palette);
  }

  function choose(palette: PaletteId) {
    latest.current = palette;
    apply(palette);
    setError(null);
    queue.current = queue.current.then(async () => {
      try {
        const response = await fetch("/api/settings/palette", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ palette }),
        });
        if (!response.ok) throw new Error();
        saved.current = palette;
      } catch {
        // 後から別の配色を押していたら、そちらの保存に任せる
        if (latest.current !== palette) return;
        apply(saved.current);
        setError("保存できませんでした。");
      }
    });
  }

  return (
    <section className="flex flex-col gap-3">
      <header>
        <h3 id="palette-heading" className="text-sm font-medium">
          カラー
        </h3>
        <p className="mt-1.5 text-[0.8125rem] leading-relaxed text-muted">
          ボタンや選択中の表示の色を選びます。この端末だけに保存します。明るい・暗いは端末の設定に合わせます。
        </p>
      </header>
      <div role="radiogroup" aria-labelledby="palette-heading" className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
        {PALETTES.map(({ id, label }) => (
          <label
            key={id}
            data-palette-preview={id}
            className={cn(
              "flex cursor-pointer flex-col gap-2 rounded-xl border bg-surface p-2.5 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent",
              selected === id ? "border-accent ring-1 ring-accent" : "border-border",
            )}
          >
            <input type="radio" name="palette" value={id} checked={selected === id} onChange={() => choose(id)} className="sr-only" />
            <span aria-hidden="true" className="flex h-[52px] overflow-hidden rounded-lg border border-border">
              <span className="w-1/4 bg-rail" />
              <span className="flex flex-1 flex-col justify-center gap-1.5 px-2">
                <span className="h-2 w-4/5 rounded-full bg-accent-surface" />
                <span className="h-2 w-1/2 self-end rounded-full bg-accent" />
              </span>
            </span>
            <span className="flex items-center gap-1.5 text-[0.8125rem] font-semibold">
              <span aria-hidden="true" className="size-3 shrink-0 rounded-full bg-accent" />
              <span className="min-w-0 flex-1 truncate">{label}</span>
              {selected === id && (
                <span aria-hidden="true" className="text-accent">
                  ✓
                </span>
              )}
            </span>
          </label>
        ))}
      </div>
      {error && (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      )}
    </section>
  );
}
