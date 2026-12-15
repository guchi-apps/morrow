"use client";

import { useEffect } from "react";

import { locateOnce, locatePermission } from "@/lib/geolocation";

const MIN_INTERVAL_MS = 10 * 60 * 1000;
const STORAGE_KEY = "morrow-quake-location-at";
/** 現在地の通知をオンへ戻した直後に、10分の制限を外して位置を送り直させる合図（#1709） */
export const QUAKE_LOCATION_RESYNC_EVENT = "morrow-quake-location-resync";

/**
 * 地震の通知に使う「最後の現在地」を、アプリを開いたとき・前面に戻ったときに送る（#1703。Hermes profileの持ち主のレイアウトだけに置く）。
 * 位置の許可が**済んでいるときだけ**取り（許可は求めない）、10分以内に送っていれば送らない。追跡はしない。
 * サーバーは約1km単位に丸めて1件だけ持ち、24時間で消す。現在地の通知をオフにしている間はサーバーが保存しない。
 */
export function QuakeLocationSync() {
  useEffect(() => {
    let stopped = false;
    const sync = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const last = Number(sessionStorage.getItem(STORAGE_KEY) ?? 0);
        if (Date.now() - last < MIN_INTERVAL_MS) return;
        if ((await locatePermission()) !== "granted") return;
        const result = await locateOnce({ timeoutMs: 8_000 });
        if (stopped || result.status !== "ok") return;
        sessionStorage.setItem(STORAGE_KEY, String(Date.now()));
        await fetch("/api/quake/location", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ latitude: result.latitude, longitude: result.longitude }),
        });
      } catch {
        // 取れない・送れない回は次の機会に（通知は自宅・登録地点でも動く）
      }
    };
    const resync = () => {
      try {
        sessionStorage.removeItem(STORAGE_KEY);
      } catch {
        // 控えが使えなくても送り直しは続ける
      }
      void sync();
    };
    void sync();
    document.addEventListener("visibilitychange", sync);
    window.addEventListener(QUAKE_LOCATION_RESYNC_EVENT, resync);
    return () => {
      stopped = true;
      window.removeEventListener(QUAKE_LOCATION_RESYNC_EVENT, resync);
      document.removeEventListener("visibilitychange", sync);
    };
  }, []);

  return null;
}
