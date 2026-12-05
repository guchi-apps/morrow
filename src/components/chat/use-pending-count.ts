"use client";

import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";

import { PENDING_REVIEWED_EVENT } from "./memory-pending-badge";

/**
 * 左メニュー・下タブの「確認待ち」の件数（#1421）。画面を移ったとき・承認や完了をしたとき・アプリへ戻ったときに取り直す。
 * 外のサービスを引くので画面の描画は待たせない。**取れなかった回は前の表示のまま**（0件と混ぜない）。
 */
export function usePendingCount(): number {
  const pathname = usePathname();
  const [count, setCount] = useState(0);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    const again = () => setRevision((value) => value + 1);
    const visible = () => {
      if (document.visibilityState === "visible") again();
    };
    window.addEventListener(PENDING_REVIEWED_EVENT, again);
    document.addEventListener("visibilitychange", visible);
    return () => {
      window.removeEventListener(PENDING_REVIEWED_EVENT, again);
      document.removeEventListener("visibilitychange", visible);
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/pending/count", { cache: "no-store", signal: controller.signal })
      .then((response) => (response.ok ? response.json() : null))
      .then((body: { count?: number | null } | null) => {
        if (typeof body?.count === "number") setCount(body.count);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [pathname, revision]);

  return count;
}
