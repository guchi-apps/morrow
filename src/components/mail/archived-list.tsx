"use client";

import { LoaderCircle, Undo2 } from "lucide-react";
import Link from "next/link";
import { useState } from "react";

import { senderName } from "@/lib/mail/contract";

import { MailNotice } from "./mail-notice";
import { useMailAction } from "./use-mail-action";

export type ArchivedItem = {
  id: string;
  /** アーカイブした時刻の表示（日本時間の「14:32」）。 */
  timeLabel: string;
  /** AIDEから本文を取れなかった行は null（件名を出さず、戻すボタンだけ出す）。 */
  from: string | null;
  subject: string | null;
};

export type ArchivedGroup = { label: string; items: ArchivedItem[] };

/**
 * 最近のアーカイブ（#1122）。アーカイブした順に日ごとに並べ、各行から受信トレイへ戻せる。
 * 押した行だけを「戻しています…」にし（他の行は押せるまま）、成功したら取り直しを待たずにその場で消す（#1451）。
 */
export function ArchivedList({ groups, back }: { groups: ArchivedGroup[]; back: string }) {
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
      <p className="flat-sec text-xs leading-relaxed text-muted">
        Morrowでアーカイブしたメールを、アーカイブした順に表示します（直近7日・最大30通）。Gmailなどで直接アーカイブしたものは出ません。
      </p>
      <div className="px-4 py-2 empty:hidden md:px-7">
        <MailNotice notice={action.notice} />
      </div>
      {visible.length === 0 && groups.length > 0 && (
        <p className="flat-sec text-sm text-muted">最近アーカイブしたメールはありません。</p>
      )}
      {visible.map((group) => (
        <section key={group.label} aria-label={group.label} >
          <h2 className="border-b border-border bg-background px-4 py-1.5 text-xs text-muted md:px-7">{group.label}</h2>
          <ul>
            {group.items.map((item) => (
              <li key={item.id} className="flex items-center gap-2.5 border-b border-border px-4 py-3 md:px-7">
                <Link href={`/mail/${encodeURIComponent(item.id)}?back=${encodeURIComponent(back)}`} className="grid min-w-0 flex-1 gap-0.5">
                  <span className="truncate text-[0.8125rem] font-medium">{item.from ? senderName(item.from) : "（取得できませんでした）"}</span>
                  <span className="truncate text-xs text-muted">{item.subject ?? "移動・削除された可能性があります"}</span>
                </Link>
                <time className="shrink-0 text-[0.6875rem] text-muted">{item.timeLabel}</time>
                <button
                  type="button"
                  disabled={busy.has(item.id)}
                  onClick={() => void restore(item.id)}
                  aria-label={`${item.subject ?? "このメール"}を受信トレイへ戻す`}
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
