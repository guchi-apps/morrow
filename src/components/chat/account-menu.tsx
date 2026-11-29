"use client";

import { ChevronUp } from "lucide-react";
import { useEffect, useRef } from "react";

/**
 * メニュー下端の利用者名（#1301）。押すと上に小さなメニューが開き、ログアウトできる。
 * 開閉は `<details>`、ログアウトはフォームのPOSTで、ハイドレーション前でも押せる。
 * 外を押した・Escで閉じるのは、JSが動いているときの上乗せ。
 */
export function AccountMenu({ userLabel, appVersion }: { userLabel: string; appVersion: string }) {
  const ref = useRef<HTMLDetailsElement>(null);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const details = ref.current;
      if (details?.open && !details.contains(event.target as Node)) details.open = false;
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, []);

  return (
    <details
      ref={ref}
      className="group relative min-w-0"
      onKeyDown={(event) => {
        const details = ref.current;
        if (event.key !== "Escape" || !details?.open) return;
        // ドロワーまで閉じないよう、ここで止める
        event.stopPropagation();
        details.open = false;
        details.querySelector("summary")?.focus();
      }}
    >
      <summary className="flex h-11 cursor-pointer list-none items-center gap-1.5 rounded-[9px] px-2.5 text-[0.8125rem] font-medium transition-colors hover:bg-rail-active focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent group-open:bg-rail-active [&::-webkit-details-marker]:hidden">
        <span className="truncate">{userLabel}</span>
        <ChevronUp className="size-3.5 shrink-0 text-muted" aria-hidden="true" />
      </summary>

      <div className="absolute bottom-full left-0 z-10 mb-1.5 w-44 rounded-xl border border-border bg-surface p-1.5 shadow-lg">
        <form action="/auth/signout" method="post">
          <button
            type="submit"
            className="w-full rounded-lg px-2.5 py-2.5 text-left text-[0.8125rem] transition-colors hover:bg-rail-active focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
          >
            ログアウト
          </button>
        </form>
        {/* どの版を見ているかを画面で分かるようにする。値は package.json の version。 */}
        <p className="px-2.5 pb-0.5 pt-1 text-[0.6875rem] text-muted">v{appVersion}</p>
      </div>
    </details>
  );
}
