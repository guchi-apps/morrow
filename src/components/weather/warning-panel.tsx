import { dayLabel, jstDayKey, jstTimeLabel } from "@/lib/day-key";
import type { Coordinates } from "@/lib/weather/rain-check";
import type { WarningLevel } from "@/lib/weather/warning-core";
import { JMA_WARNING_PAGE, warningsAt } from "@/lib/weather/warnings";
import { cn } from "@/lib/utils";

/** 色は気象庁の区分（注意報＝黄・警報＝赤・危険警報＝紫・特別警報＝黒） */
const LEVEL_CLASS: Record<WarningLevel, string> = {
  2: "bg-warn-advisory text-warn-advisory-foreground",
  3: "bg-warn-warning text-white",
  4: "bg-warn-danger text-white",
  5: "bg-warn-emergency border-warn-emergency-border text-white",
};

function JmaLink({ href, children }: { href: string; children: string }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className="ml-auto underline underline-offset-2">
      {children} ↗
    </a>
  );
}

/** 地点の市町村に発表中の注意報・警報・特別警報（#1464）。「発表なし」と「取得できない」は分けて出す。 */
export async function WarningPanel({ point }: { point: Coordinates }) {
  const result = await warningsAt(point);

  if (result.status === "outside") {
    return <p className="text-xs text-muted">市町村が特定できないため、注意報・警報は表示していません。</p>;
  }
  if (result.status === "error") {
    return (
      <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-[10px] bg-danger-surface px-3 py-2 text-[0.8125rem] text-danger">
        <span>注意報・警報を取得できませんでした。</span>
        <JmaLink href={JMA_WARNING_PAGE}>気象庁で確認</JmaLink>
      </div>
    );
  }

  const { municipality, warnings, reportedAt, floodFailed, url } = result;
  const reported = reportedAt ? new Date(reportedAt) : null;

  return (
    <section aria-label="注意報・警報" className="flex flex-col gap-1.5 border-b border-border pb-2.5">
      {warnings.length > 0 && (
        <ul className="flex flex-wrap gap-1.5">
          {warnings.map((warning) => (
            <li key={warning.name} className={cn("rounded-md border border-transparent px-2.5 py-0.5 text-[0.8125rem] font-bold", LEVEL_CLASS[warning.level])}>
              {warning.name}
              {warning.partial && `（${warning.partial}）`}
            </li>
          ))}
        </ul>
      )}
      <p className="flex flex-wrap gap-x-3 gap-y-1 text-[0.6875rem] text-muted">
        <span>
          {warnings.length === 0
            ? `${municipality}に${floodFailed ? "気象の" : ""}注意報・警報は発表されていません`
            : `${municipality}（気象庁${reported ? ` ${dayLabel(jstDayKey(reported))} ${jstTimeLabel(reported)}発表` : ""}）`}
        </span>
        <JmaLink href={url}>気象庁で詳しく見る</JmaLink>
      </p>
      {floodFailed && <p className="text-[0.6875rem] text-danger">氾濫の情報は取得できませんでした。</p>}
    </section>
  );
}
