"use client";

import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";

import { MenuBadge } from "./menu-badge";

/** 確認待ちを承認・却下したことを知らせる（画面を移らないので、件数を取り直す合図が要る。#1244）。 */
export const PENDING_REVIEWED_EVENT = "morrow:pending-reviewed";

/**
 * 記憶の確認待ちの件数バッジ（#1155）。ナッジの自動見直しが会話の後で作った保留は通知されないので、メニューを開いたとき・
 * 画面を移ったとき・承認や却下をしたときに件数を取り直して補う。**取れなかった回は何も出さない**（0件と混ぜない）。Hermesが落ちていてもメニューを遅らせない。
 */
export function MemoryPendingBadge() {
  const pathname = usePathname();
  const [count, setCount] = useState<number | null>(null);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    const onReviewed = () => setRevision((value) => value + 1);
    window.addEventListener(PENDING_REVIEWED_EVENT, onReviewed);
    return () => window.removeEventListener(PENDING_REVIEWED_EVENT, onReviewed);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/hermes/memory/pending-count", { cache: "no-store", signal: controller.signal })
      .then((response) => (response.ok ? response.json() : null))
      .then((body: { count?: number | null } | null) => setCount(typeof body?.count === "number" ? body.count : null))
      .catch(() => {});
    return () => controller.abort();
  }, [pathname, revision]);

  if (count === null) return null;
  return <MenuBadge count={count} label={`記憶の確認待ち${count}件`} />;
}
