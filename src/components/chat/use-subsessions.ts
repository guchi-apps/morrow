"use client";

import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";

import type { SubsessionListItem } from "@/lib/subsession/core";

import { PENDING_REVIEWED_EVENT } from "./memory-pending-badge";

/** 分けた会話を作った・完了にしたときに飛ばすイベント（左メニューを取り直す）。 */
export const SUBSESSIONS_CHANGED_EVENT = "morrow:subsessions-changed";

/**
 * 左メニューの分けた会話の一覧（#1749）。画面を移ったとき・作成や完了をしたとき・アプリへ戻ったときに取り直す。
 * ページの描き直しに頼らないのは、実行中の会話の画面を作り直さないため。取れなかった回は前の表示のまま。
 */
export function useSubsessions(enabled: boolean): SubsessionListItem[] {
  const pathname = usePathname();
  const [items, setItems] = useState<SubsessionListItem[]>([]);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    const again = () => setRevision((value) => value + 1);
    const visible = () => {
      if (document.visibilityState === "visible") again();
    };
    window.addEventListener(SUBSESSIONS_CHANGED_EVENT, again);
    window.addEventListener(PENDING_REVIEWED_EVENT, again);
    document.addEventListener("visibilitychange", visible);
    return () => {
      window.removeEventListener(SUBSESSIONS_CHANGED_EVENT, again);
      window.removeEventListener(PENDING_REVIEWED_EVENT, again);
      document.removeEventListener("visibilitychange", visible);
    };
  }, []);

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    fetch("/api/hermes/subsessions", { cache: "no-store", signal: controller.signal })
      .then((response) => (response.ok ? response.json() : null))
      .then((body: { subsessions?: SubsessionListItem[] } | null) => {
        if (Array.isArray(body?.subsessions)) setItems(body.subsessions);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [enabled, pathname, revision]);

  return items;
}
