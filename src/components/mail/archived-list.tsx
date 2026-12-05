"use client";

import { LoaderCircle, Undo2 } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { senderName } from "@/lib/mail/contract";

import { MailNotice } from "./mail-notice";
import { ARCHIVED_DESCRIPTION } from "./mail-skeleton";
import { useMailAction } from "./use-mail-action";

export type ArchivedItem = {
  id: string;
  /** アーカイブした時刻の表示（日本時間の「14:32」）。 */
  timeLabel: string;
  from: string;
  subject: string;
  /** 本文の冒頭（#1458）。本文が無ければ空。 */
  preview: string;
};

export type ArchivedGroup = { label: string; items: ArchivedItem[] };

/**
 * 最近のアーカイブ（#1122）。アーカイブした順に日ごとに並べ、各行から受信トレイへ戻せる。
 * 押した行だけを「戻しています…」にし（他の行は押せるまま）、成功したら取り直しを待たずにその場で消す（#1451）。
 */
export function ArchivedList({ groups, failed, back }: { groups: ArchivedGroup[]; failed: number; back: string }) {
  const router = useRouter();
  const [reloading, startReload] = useTransition();
  const action = useMailAction();
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [restored, setRestored] = useState<ReadonlySet<string>>(new Set());
  const visible = groups
    .map((group) => ({ ...group, items: group.items.filter((item) => !restored.has(item.id)) }))
    .filter((group) => group.items.length > 0);

  async function restore(id: string) {
    setBusy((prev) => new Set(prev).add(id));
    const ok = await action.apply("inbox", [id]);
    setBusy((prev) => {
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
    if (ok) setRestored((prev) => new Set(prev).add(id));
  }

  return (
    <div className="flex flex-col">
      <p className="flat-sec text-xs leading-relaxed text-muted">{ARCHIVED_DESCRIPTION}</p>
      <div className="px-4 py-2 empty:hidden md:px-7">
        <MailNotice notice={action.notice} />
      </div>
      {failed > 0 && (
        <p role="status" className="flat-sec text-xs text-muted">
          {failed}通を読み込めませんでした。
          <button type="button" disabled={reloading} onClick={() => startReload(() => router.refresh())} className="ml-2 text-accent disabled:opacity-60">
            {reloading ? "読み込み中…" : "再読み込み"}
          </button>
        </p>
      )}
      {visible.length === 0 && groups.length > 0 && failed === 0 && (
        <p className="flat-sec text-sm text-muted">最近アーカイブしたメールはありません。</p>
      )}
      {visible.map((group) => (
        <section key={group.label} aria-label={group.label} >
          <h2 className="border-b border-border bg-background px-4 py-1.5 text-xs text-muted md:px-7">{group.label}</h2>
          <ul>
            {group.items.map((item) => (
              <li key={item.id} className="flex items-center gap-2.5 border-b border-border px-4 py-3 md:px-7">
                <Link href={`/mail/${encodeURIComponent(item.id)}?back=${encodeURIComponent(back)}`} className="grid min-w-0 flex-1 gap-0.5">
                  <span className="truncate text-[0.8125rem] font-medium">{senderName(item.from)}</span>
                  <span className="truncate text-xs">{item.subject}</span>
                  {item.preview && <span className="truncate text-xs text-muted">{item.preview}</span>}
                </Link>
                <time className="shrink-0 text-[0.6875rem] text-muted">{item.timeLabel}</time>
                <button
                  type="button"
                  disabled={busy.has(item.id)}
                  onClick={() => void restore(item.id)}
                  aria-label={`${item.subject}を受信トレイへ戻す`}
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-border px-2 py-1.5 text-xs hover:bg-rail-active disabled:opacity-60"
                >
                  {busy.has(item.id) ? (
                    <>
                      <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
                      <span>戻しています…</span>
                    </>
                  ) : (
                    <>
                      <Undo2 className="size-3.5" aria-hidden="true" />
                      <span className="hidden sm:inline">受信トレイへ戻す</span>
                      <span className="sm:hidden">戻す</span>
                    </>
                  )}
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
