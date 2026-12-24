"use client";

import { CalendarDays, CloudRain, Inbox, ListChecks } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";

import { locateOnce, locatePermission } from "@/lib/geolocation";
import { readGreeting, type Greeting, type GreetingRowKind } from "@/lib/hermes/greeting-core";

/**
 * チャットを開いたときの秘書の声かけ（#1546）。あいさつの一言・「今日のようす」・頼めそうなことのチップ。
 *
 * - **画面だけのもの**で、Hermesへは送らない（会話の文脈・履歴に入らない）。新しい会話を開くたびに作り直す（`key`）
 * - 位置は許可済みのときだけ1回取る（許可を求めない。3秒で諦めて自宅の天気）
 * - 会話を始めたら（`active` が偽）チップを消し、「◯時点」として薄く残す（古い値を今の値に見せない）
 * - 取れなかった回は何も出さない（従来の空の案内に任せる）
 */

const ICONS: Record<GreetingRowKind, typeof CalendarDays> = {
  schedule: CalendarDays,
  tasks: ListChecks,
  rain: CloudRain,
  pending: Inbox,
};

async function hereIfAllowed(): Promise<{ latitude: number; longitude: number } | null> {
  try {
    if ((await locatePermission()) !== "granted") return null;
    const result = await locateOnce({ timeoutMs: 3000, maximumAgeMs: 10 * 60_000 });
    return result.status === "ok" ? { latitude: result.latitude, longitude: result.longitude } : null;
  } catch {
    return null;
  }
}

type Props = {
  /** 会話を始める前（チップを出す）か。 */
  active: boolean;
  /** チップを押したときに、その文で送る。 */
  onAsk: (text: string) => void;
  /** 送信できない間（実行中・復元中）はチップを押せなくする。 */
  disabled: boolean;
  /** 取得できなかった（出すものが無い）とき。親が従来の案内を出す。 */
  onUnavailable?: () => void;
};

export function SecretaryGreeting({ active, onAsk, disabled, onUnavailable }: Props) {
  const [greeting, setGreeting] = useState<Greeting | null>(null);
  const [state, setState] = useState<"loading" | "ok" | "failed">("loading");

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const location = await hereIfAllowed();
        if (controller.signal.aborted) return;
        const response = await fetch("/api/hermes/greeting", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(location ? { location } : {}),
          cache: "no-store",
          signal: controller.signal,
        });
        const data = readGreeting(response.ok ? await response.json().catch(() => null) : null);
        if (controller.signal.aborted) return;
        if (data) {
          setGreeting(data);
          setState("ok");
        } else {
          setState("failed");
          onUnavailable?.();
        }
      } catch {
        if (controller.signal.aborted) return;
        setState("failed");
        onUnavailable?.();
      }
    })();
    return () => controller.abort();
    // 開いた時点の1回だけ（作り直しは親の `key` で行う）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (state === "failed") return null;
  if (state === "loading" || !greeting) {
    // 会話を始めた後に遅れて届く分は出さない（会話の途中に割り込ませない）
    if (!active) return null;
    return (
      <p role="status" className="py-6 text-center text-xs text-muted">
        秘書が今日のようすを確かめています…
      </p>
    );
  }

  return (
    <section aria-label="秘書からの声かけ" className={`flex flex-col gap-2.5 ${active ? "" : "opacity-70"}`}>
      <p className="-mb-1.5 text-[11px] text-muted">秘書<span className="ml-2">{greeting.at}</span></p>
      <div className="max-w-[88%] self-start rounded-2xl rounded-bl-sm border border-border bg-surface px-3.5 py-2 text-sm">{greeting.message}</div>
      {greeting.rows.length > 0 && (
        <div className="rounded-2xl border border-border bg-surface px-3.5 py-2.5 text-[13px]">
          <h2 className="mb-1 text-xs font-medium text-muted">{active ? "今日のようす" : `今日のようす（${greeting.at}時点）`}</h2>
          <ul className="flex flex-col">
            {greeting.rows.map((row) => {
              const Icon = ICONS[row.kind];
              return (
                <li key={row.kind} className="flex items-start gap-2.5 border-t border-border py-1.5 first:border-t-0">
                  <Icon className={`mt-0.5 size-4 shrink-0 ${row.kind === "rain" && !row.failed ? "text-rain" : "text-muted"}`} aria-hidden="true" />
                  <div className={`min-w-0 flex-1 ${row.failed ? "text-muted" : ""}`}>
                    {row.lines.map((line) => (
                      <p key={line} className="break-words">
                        {line}
                      </p>
                    ))}
                    {row.sub && <p className="break-words text-xs text-muted">{row.sub}</p>}
                  </div>
                  {row.href && active && (
                    <Link href={row.href} className="shrink-0 text-xs text-accent hover:underline">
                      開く
                    </Link>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {active && greeting.chips.length > 0 && (
        <div className="flex flex-wrap gap-1.5" aria-label="頼めそうなこと">
          {greeting.chips.map((chip, index) => (
            <button
              key={chip}
              type="button"
              disabled={disabled}
              onClick={() => onAsk(chip)}
              className={`rounded-full border px-3 py-1 text-[12.5px] disabled:opacity-50 ${
                index === 0 ? "border-accent bg-accent-surface text-accent" : "border-border bg-background text-foreground hover:bg-rail-active"
              } ${index >= 3 ? "max-sm:hidden" : ""}`}
            >
              {chip}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
