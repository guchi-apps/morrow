import { Bar, LoadingLabel } from "@/components/ui/page-skeleton";

import { MailBackLinkFromQuery } from "./mail-back-link";

const BODY_LINES = ["w-[96%]", "w-[88%]", "w-[92%]", "w-[70%]", null, "w-[94%]", "w-[82%]", "w-[60%]"];

/**
 * 本文を取得している間の形（#699）。並びは本文の画面（`/mail/[id]/page.tsx`）に揃えてあり、
 * 届いたときに位置がずれない。
 */
export function MailDetailSkeleton() {
  return (
    <div className="mobile-tab-pad min-h-0 flex-1 overflow-y-auto bg-surface">
      <MailBackLinkFromQuery />
      <div className="mx-auto flex w-full max-w-[900px] flex-col">
        <div>
          <div className="flex flex-col gap-2 px-4 py-4 md:px-7">
            <Bar className="h-5 w-[62%]" />
            <Bar className="mt-1 h-3 w-[40%]" />
            <Bar className="h-3 w-[32%]" />
            <Bar className="h-3 w-[26%]" />
          </div>
          <div className="flex flex-col gap-2.5 border-t border-border px-4 py-4 md:px-7">
            <LoadingLabel>本文を読み込んでいます</LoadingLabel>
            {BODY_LINES.map((width, index) =>
              width ? <Bar key={index} className={`h-3 ${width}`} /> : <div key={index} className="h-1.5" />,
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/** 一覧の画面で上に固定する帯（#997）のクラス。本物の画面と、直前の一覧を出す待ち画面（#1389）で共有する。 */
export const MAIL_LIST_STICKY_CLASS = "sticky top-0 z-10 flex flex-col gap-2 border-b border-border bg-surface px-4 pb-2.5 pt-3 md:px-7 md:pt-5";

const ROW_WIDTHS = ["w-[72%]", "w-[58%]", "w-[80%]", "w-[64%]", "w-[76%]", "w-[52%]"];

/** 一覧を取得している間の形（#699）。見出しと行だけを描く。 */
export function MailListSkeleton() {
  return (
    <div className="mobile-tab-pad min-h-0 flex-1 overflow-y-auto bg-surface">
      <div className="mx-auto flex w-full max-w-[900px] flex-col">
        {/* 一覧の画面の固定部分（表示切替＋検索。#997）と同じ高さ・並び */}
        <div className="flex flex-col gap-2 border-b border-border px-4 pb-2.5 pt-3 md:px-7 md:pt-5">
          <div className="flex items-center justify-between gap-3">
            <Bar className="h-7 w-[230px] rounded-full" />
            <LoadingLabel>メールを読み込んでいます</LoadingLabel>
          </div>
          <Bar className="h-[30px] w-full rounded-[9px]" />
        </div>
        <MailRowsSkeleton />
      </div>
    </div>
  );
}

/** 一覧の行だけのスケルトン。表示切替を押した直後に、固定部分は残して一覧だけへ差し込む（#1053）。 */
export function MailRowsSkeleton() {
  return (
    <ul className="border-b border-border" aria-hidden="true">
      {ROW_WIDTHS.map((width, index) => (
        <li key={index} className="flex items-center gap-2.5 border-t border-border px-4 py-3 first:border-t-0 md:px-7">
          <div className="grid min-w-0 flex-1 gap-1.5 md:grid-cols-[170px_1fr_auto] md:items-center md:gap-3">
            <Bar className="h-3.5 w-[60%] md:w-[120px]" />
            <Bar className={`h-3 ${width}`} />
            <Bar className="hidden h-3 w-10 md:block" />
          </div>
        </li>
      ))}
    </ul>
  );
}

/** 「最近のアーカイブ」の説明文。本物の一覧と読み込み中の枠で共有する。 */
export const ARCHIVED_DESCRIPTION =
  "Morrowでアーカイブしたメールを、アーカイブした順に表示します（直近7日・最大30通）。Gmailなどで直接アーカイブしたものは出ません。";

/** 「最近のアーカイブ」（#1122）へ切り替える間の形（#1450）。説明文は先に出し、行だけを枠にする。 */
export function MailArchivedSkeleton() {
  return (
    <div className="flex flex-col">
      <p className="flat-sec text-xs leading-relaxed text-muted">{ARCHIVED_DESCRIPTION}</p>
      <div className="border-b border-border px-4 py-2 md:px-7">
        <LoadingLabel>アーカイブしたメールを読み込んでいます</LoadingLabel>
      </div>
      <ul aria-hidden="true">
        {ROW_WIDTHS.map((width, index) => (
          <li key={index} className="flex items-center gap-2.5 border-b border-border px-4 py-3 md:px-7">
            <div className="grid min-w-0 flex-1 gap-1.5">
              <Bar className="h-3.5 w-[46%] max-w-[220px]" />
              <Bar className={`h-3 ${width}`} />
              <Bar className="h-3 w-[80%]" />
            </div>
            <Bar className="h-8 w-16 shrink-0 rounded-lg" />
          </li>
        ))}
      </ul>
    </div>
  );
}
