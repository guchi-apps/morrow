"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { QUAKE_LOCATION_RESYNC_EVENT } from "@/components/quake/quake-location-sync";
import { cn } from "@/lib/utils";

export type QuakePointRow = {
  /** 自宅は `home`、現在地は `current`、登録地点はその行のid */
  key: string;
  name: string;
  note: string;
  enabled: boolean;
  /** 自宅が取れていない（AIDE未接続など）ときは切り替えられない */
  disabled?: boolean;
};

/** 通知する地点の切り替え（#1703）。押すとすぐ保存し、失敗したら戻す */
export function QuakePointsCard({ rows }: { rows: QuakePointRow[] }) {
  const router = useRouter();
  const [state, setState] = useState<Record<string, boolean>>(() => Object.fromEntries(rows.map((row) => [row.key, row.enabled])));
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);

  const toggle = async (row: QuakePointRow) => {
    const next = !state[row.key];
    setError(null);
    setPending(row.key);
    setState((current) => ({ ...current, [row.key]: next }));
    try {
      const body = row.key === "home" ? { home: next } : row.key === "current" ? { current: next } : { placeId: row.key, notify: next };
      const response = await fetch("/api/quake/settings", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      if (!response.ok) throw new Error("保存できませんでした");
      // 現在地をオンへ戻したら、保存した位置が消えているので10分の制限を外して送り直す（#1709）
      if (row.key === "current" && next) window.dispatchEvent(new Event(QUAKE_LOCATION_RESYNC_EVENT));
      router.refresh();
    } catch {
      setState((current) => ({ ...current, [row.key]: !next }));
      setError("保存できませんでした。もう一度お試しください。");
    } finally {
      setPending(null);
    }
  };

  return (
    <section className="flat-sec">
      <h2 className="mb-1 flex items-center gap-2 text-[0.8125rem] font-bold">
        通知する地点 <span className="text-[0.6875rem] font-normal text-muted">震度1以上で知らせる</span>
      </h2>
      <ul>
        {rows.map((row) => (
          <li key={row.key} className="flex items-center justify-between gap-3 border-b border-border py-2 last:border-b-0">
            <span className="min-w-0">
              <b className="block text-[0.8125rem]">{row.name}</b>
              <small className="block text-[0.6875rem] text-muted">{row.note}</small>
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={state[row.key]}
              aria-label={`${row.name}で通知する`}
              disabled={row.disabled || pending === row.key}
              onClick={() => void toggle(row)}
              className={cn(
                "relative h-6 w-10 shrink-0 rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-40",
                state[row.key] ? "bg-accent" : "bg-border",
              )}
            >
              <span className={cn("absolute top-0.5 size-5 rounded-full bg-white transition-all", state[row.key] ? "left-[18px]" : "left-0.5")} />
            </button>
          </li>
        ))}
      </ul>
      {error && (
        <p role="alert" className="mt-1 text-xs text-danger">
          {error}
        </p>
      )}
      <p className="mt-1 text-[0.6875rem] text-muted">地点の追加は天気画面の「登録」から。通知そのもののオン・オフは設定の「通知の種類」で。</p>
    </section>
  );
}
