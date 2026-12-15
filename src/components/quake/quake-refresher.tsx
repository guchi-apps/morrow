"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

/** 地震の画面を開いている間だけ、5秒ごとに画面を取り直す（緊急地震速報の帯を出すため。#1703）。裏にいる間は止める */
export function QuakeRefresher({ intervalMs = 5_000 }: { intervalMs?: number }) {
  const router = useRouter();
  useEffect(() => {
    const tick = () => {
      if (document.visibilityState === "visible") router.refresh();
    };
    const timer = window.setInterval(tick, intervalMs);
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [router, intervalMs]);
  return null;
}
