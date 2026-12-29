import { ChevronRight } from "lucide-react";

import { KmoniView } from "@/components/weather/kmoni-view";
import { dayLabel, jstDayKey, jstTimeLabel } from "@/lib/day-key";
import { cn } from "@/lib/utils";
import { KMONI_PAGE, KMONI_TERMS_PAGE } from "@/lib/weather/kmoni-core";
import { LOCAL_QUAKE_LIMIT, intensityLabel, intensityRank, type Intensity, type Quake } from "@/lib/weather/quake-core";
import { JMA_QUAKE_PAGE, JMA_TSUNAMI_PAGE, currentTsunami, quakesAt } from "@/lib/weather/quakes";
import type { Coordinates } from "@/lib/weather/rain-check";

/** 震度の札の色。4は注意報の黄、6は警報の赤、7は危険警報の紫に揃え、5は間の橙 */
const INTENSITY_CLASS: Record<Intensity, string> = {
  "1": "bg-topic-surface text-topic",
  "2": "bg-topic-surface text-topic",
  "3": "bg-rain text-rain-foreground",
  "4": "bg-warn-advisory text-warn-advisory-foreground",
  "5-": "bg-quake-strong text-quake-strong-foreground",
  "5+": "bg-quake-strong text-quake-strong-foreground",
  "6-": "bg-warn-warning text-white",
  "6+": "bg-warn-warning text-white",
  "7": "bg-warn-danger text-white",
};

export function ExternalLink({ href, children, className }: { href: string; children: string; className?: string }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className={cn("underline underline-offset-2", className)}>
      {children} ↗
    </a>
  );
}

export function IntensityBadge({ intensity, caption }: { intensity: Intensity; caption?: string }) {
  return (
    <span className={cn("inline-flex min-w-12 flex-col items-center rounded-[7px] px-1.5 py-0.5 leading-tight", INTENSITY_CLASS[intensity])}>
      <span className="text-[0.8125rem] font-extrabold">{intensityLabel(intensity)}</span>
      {caption && <span className="max-w-16 truncate text-[0.5625rem] font-semibold">{caption}</span>}
    </span>
  );
}

const whenLabel = (at: number, now: number) => {
  const date = new Date(at);
  const day = jstDayKey(date);
  const name = day === jstDayKey(new Date(now)) ? "今日" : day === jstDayKey(new Date(now - 86_400_000)) ? "昨日" : dayLabel(day);
  return { day: name, time: jstTimeLabel(date) };
};

export const depthLabel = (depthKm: number | null) => (depthKm === null ? null : depthKm === 0 ? "ごく浅い" : `深さ約${depthKm}km`);

export function QuakeRow({ quake, badge, meta, now }: { quake: Quake; badge: React.ReactNode; meta: (string | null)[]; now: number }) {
  const when = whenLabel(quake.occurredAt, now);
  return (
    <li className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2.5 border-b border-border py-1.5 last:border-b-0">
      {badge}
      <span className="min-w-0">
        <span className="block truncate text-[0.8125rem] font-bold">
          {quake.epicenter ?? "震源は調査中"}
          {quake.magnitude && <span className="ml-1.5 font-normal">M{quake.magnitude}</span>}
        </span>
        <span className="flex flex-wrap gap-x-3 text-[0.6875rem] text-muted">
          {meta.filter(Boolean).map((part) => (
            <span key={part}>{part}</span>
          ))}
        </span>
      </span>
      <span className="text-right text-[0.6875rem] text-muted tabular-nums">
        {when.day}
        <br className="sm:hidden" />
        <span className="max-sm:hidden"> </span>
        {when.time}
      </span>
    </li>
  );
}

/**
 * 地点の地震の欄（#1664）。注意報・警報の下に置く。既定で閉じたアコーディオンで、閉じた行にも最大震度と件数を出す。
 * 津波の発表中だけは閉じていても欄の外に赤い帯で出す。「揺れなし」と「取得できない」は分ける。
 *
 * 強震モニタは `showKmoni`（Hermes profileの持ち主）のときだけ。それ以外は防災科研へのリンクだけ。
 */
export async function QuakePanel({ point, showKmoni, now }: { point: Coordinates; showKmoni: boolean; now: number }) {
  const [result, tsunami] = await Promise.all([quakesAt(point, now), currentTsunami(now)]);

  const place = result.status === "ok" ? result.municipality : null;
  const local = result.status === "ok" ? result.local : [];
  const major = result.status === "error" ? [] : result.major;
  const strongest = local.length > 0 ? local.reduce((a, b) => (intensityRank(b.intensity) > intensityRank(a.intensity) ? b : a)) : null;

  const summary =
    result.status === "error"
      ? "地震情報を取得できませんでした"
      : result.status === "outside"
        ? "市町村が特定できないため、この地点の揺れは表示していません"
        : local.length === 0
          ? `${place}は24時間以内の揺れなし`
          : `${place}で最大震度${intensityLabel(strongest!.intensity)}${strongest!.preliminary ? "（県内の速報）" : ""}、24時間で${local.length}件`;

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

      <details className="group border-b border-border">
        <summary className="flex cursor-pointer list-none items-center gap-2 py-2.5 text-[0.8125rem] [&::-webkit-details-marker]:hidden">
          <ChevronRight className="size-4 shrink-0 text-muted transition-transform group-open:rotate-90" aria-hidden="true" />
          <span className="font-bold">地震</span>
          {strongest && <IntensityBadge intensity={strongest.intensity} />}
          <span className={cn("min-w-0 truncate text-xs", result.status === "error" ? "text-danger" : "text-muted")}>{summary}</span>
        </summary>

        <div className="flex flex-col gap-2 pb-3">
          {result.status === "error" ? (
            <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-[10px] bg-danger-surface px-3 py-2 text-[0.8125rem] text-danger">
              <span>地震情報を取得できませんでした。</span>
              <ExternalLink href={JMA_QUAKE_PAGE} className="ml-auto">
                気象庁で確認
              </ExternalLink>
            </div>
          ) : (
            <>
              {result.status === "ok" &&
                (local.length === 0 ? (
                  <p className="text-xs text-muted">24時間以内に、{place}で揺れは観測されていません。</p>
                ) : (
                  <ul>
                    {local.slice(0, LOCAL_QUAKE_LIMIT).map((item) => (
                      <QuakeRow
                        key={item.quake.eid}
                        quake={item.quake}
                        now={now}
                        badge={<IntensityBadge intensity={item.intensity} caption={item.preliminary ? "県内" : place ?? undefined} />}
                        meta={[
                          item.preliminary ? "震度速報（市町村別は未発表）" : null,
                          depthLabel(item.quake.depthKm),
                          item.quake.maxIntensity ? `最大震度${intensityLabel(item.quake.maxIntensity)}` : null,
                        ]}
                      />
                    ))}
                  </ul>
                ))}

              {major.length > 0 && (
                <details>
                  <summary className="cursor-pointer py-1 text-xs text-topic">全国の大きな地震（24時間以内の震度5弱以上）{major.length}件</summary>
                  <ul>
                    {major.map((quake) => {
                      const here = local.some((item) => item.quake.eid === quake.eid);
                      return (
                        <QuakeRow
                          key={quake.eid}
                          quake={quake}
                          now={now}
                          badge={<IntensityBadge intensity={quake.maxIntensity!} caption="最大" />}
                          meta={[depthLabel(quake.depthKm), place && !here ? `${place}では観測なし` : null]}
                        />
                      );
                    })}
                  </ul>
                </details>
              )}
            </>
          )}

          <p className="text-[0.6875rem] text-muted">
            気象庁の地震情報より　<ExternalLink href={JMA_QUAKE_PAGE}>気象庁で詳しく見る</ExternalLink>
          </p>
          {tsunami.status === "error" && <p className="text-[0.6875rem] text-danger">津波の情報を取得できませんでした。</p>}

          {showKmoni ? (
            <KmoniView />
          ) : (
            <p className="text-[0.6875rem] text-muted">
              リアルタイムの揺れは <ExternalLink href={KMONI_PAGE}>防災科研の強震モニタ</ExternalLink> で見られます。
            </p>
          )}
          {showKmoni && (
            <p className="text-[0.6875rem] text-muted">
              強震モニタ: 防災科学技術研究所　<ExternalLink href={KMONI_TERMS_PAGE}>利用条件</ExternalLink>
            </p>
          )}
        </div>
      </details>
    </div>
  );
}
