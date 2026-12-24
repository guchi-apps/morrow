import { ChevronRight } from "lucide-react";
import Link from "next/link";
import { redirect } from "next/navigation";

import { listThreads } from "@/lib/chat-thread/view";
import { dayLabel, jstDayKey } from "@/lib/day-key";
import { profileOwnerUser } from "@/lib/hermes/profile-owner";

export const metadata = { title: "テーマ" };
export const dynamic = "force-dynamic";

/** 会話の発言をまとめたテーマの一覧（#1626）。新しく話した順。 */
export default async function ThreadsPage() {
  const user = await profileOwnerUser();
  if (!user) redirect("/");
  const threads = await listThreads(user.id);

  return (
    <div className="mobile-tab-pad min-h-0 flex-1 overflow-y-auto bg-surface">
      <div className="mx-auto flex w-full max-w-[760px] flex-col">
        <div className="flat-sec flex items-center justify-between gap-2 py-2 text-xs">
          <Link href="/chat" className="text-accent underline">
            ← チャットへ戻る
          </Link>
          <span className="text-muted">新しく話した順</span>
        </div>
        {threads.length === 0 ? (
          <p className="px-4 py-10 text-center text-sm text-muted">まだテーマはありません。チャットで話すと、ここに話ごとにまとまります。</p>
        ) : (
          <ul>
            {threads.map((thread) => (
              <li key={thread.id} className="flat-sec">
                <Link href={`/threads/${thread.id}`} className="flex items-center gap-3 py-3 hover:opacity-80">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm">{thread.title}</span>
                    <span className="text-xs text-muted">
                      {dayLabel(jstDayKey(new Date(thread.lastAt)))}
                      <span className="ml-3">発言 {thread.count}件</span>
                    </span>
                  </span>
                  <ChevronRight className="size-4 shrink-0 text-muted" aria-hidden="true" />
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
