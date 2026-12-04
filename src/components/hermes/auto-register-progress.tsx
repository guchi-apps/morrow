"use client";

import { Loader2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { PENDING_REVIEWED_EVENT } from "@/components/chat/memory-pending-badge";

/**
 * 自動登録が画面の表示に間に合わなかったときの表示（#1374）。終わりを1回だけ待ち、一覧と件数バッジを取り直す。
 * 取り直した画面がまた「処理中」でも繰り返さない（このコンポーネントは残ったまま、何も出さない）。
 */
export function AutoRegisterProgress() {
  const router = useRouter();
  const [state, setState] = useState<"waiting" | "done" | "failed">("waiting");

  useEffect(() => {
    const controller = new AbortController();
    async function wait() {
      try {
        const response = await fetch("/api/hermes/auto-register", { cache: "no-store", signal: controller.signal });
        if (!response.ok) throw new Error(String(response.status));
        setState("done");
        window.dispatchEvent(new Event(PENDING_REVIEWED_EVENT));
        router.refresh();
      } catch {
        if (!controller.signal.aborted) setState("failed");
      }
    }
    void wait();
    return () => controller.abort();
  }, [router]);

  if (state === "done") return null;
  return (
    <p role="status" className="flex items-center gap-2 text-xs text-muted">
      {state === "waiting" && <Loader2 className="size-3.5 shrink-0 animate-spin" aria-hidden="true" />}
      {state === "waiting"
        ? "自動登録を処理しています。終わると一覧を更新します。"
        : "自動登録の状況を確認できませんでした。画面を開き直すと反映されます。"}
    </p>
  );
}
