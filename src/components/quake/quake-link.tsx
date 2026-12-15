import { ChevronRight } from "lucide-react";
import Link from "next/link";

import { ExternalLink } from "@/components/weather/quake-panel";
import { jstTimeLabel } from "@/lib/day-key";
import { JMA_TSUNAMI_PAGE, currentTsunami } from "@/lib/weather/quakes";

/**
 * 天気画面の地震欄の代わり（Hermes profileの持ち主。#1703）。地震の情報は「地震」の画面へ移したので、ここは画面へのリンクと、
 * 発表中の津波の帯だけを出す（津波は地点によらず、見落とさないよう天気画面にも残す）。
 */
export async function QuakeLink({ now }: { now: number }) {
  const tsunami = await currentTsunami(now);
  return (
    <div className="flex flex-col gap-2">
      {tsunami.status === "ok" && tsunami.tsunami && (
        <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-[10px] bg-danger-surface px-3 py-2 text-[0.8125rem] text-danger">
          <b className="text-sm">{tsunami.tsunami.label}</b>
          <span>
            {tsunami.tsunami.areas[0]}
            {tsunami.tsunami.areaCount > 1 && `ほか${tsunami.tsunami.areaCount - 1}区域`}に発表中
            {tsunami.tsunami.reportedAt && `（${jstTimeLabel(new Date(tsunami.tsunami.reportedAt))}）`}
          </span>
          <ExternalLink href={JMA_TSUNAMI_PAGE} className="ml-auto">
            気象庁で確認
          </ExternalLink>
        </div>
      )}
      {tsunami.status === "error" && <p className="text-[0.6875rem] text-danger">津波の情報を取得できませんでした。</p>}
      <Link href="/quake" className="flex items-center gap-2 border-b border-border py-2.5 text-[0.8125rem] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
        <ChevronRight className="size-4 shrink-0 text-muted" aria-hidden="true" />
        <b>地震</b>
        <span className="text-xs text-muted">強震モニタ・揺れの一覧・通知する地点は「地震」の画面で</span>
      </Link>
    </div>
  );
}
