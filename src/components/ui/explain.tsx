import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

/**
 * 優先度の低い説明を押して開く形にする（UIの基準。#1832）。`<details>` なのでJSなしで開け、
 * スマホでも読める。常に見せる必要がある注意（取り消せない操作・外部へ送る内容）には使わない。
 */
export function Explain({ label = "説明", className, children }: { label?: string; className?: string; children: ReactNode }) {
  return (
    <details className={cn("text-xs leading-relaxed text-muted", className)}>
      <summary className="w-fit cursor-pointer select-none">{label}</summary>
      <div className="mt-1">{children}</div>
    </details>
  );
}
