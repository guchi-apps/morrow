import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { PastConversation } from "@/components/history/past-conversation";
import { db } from "@/lib/db";
import { SESSION_ID_PATTERN } from "@/lib/hermes/contract";
import { profileOwnerUser } from "@/lib/hermes/profile-owner";
import { isMailMessageId } from "@/lib/mail/contract";

export const metadata = { title: "過去の会話" };
export const dynamic = "force-dynamic";

/** 過去の会話の中身（#1614）。自分のセッションだけ。会話1本の側にある会話はチャットの該当位置へ移す。 */
export default async function PastConversationPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await profileOwnerUser();
  if (!user) redirect("/");
  const { id } = await params;
  const sessionId = decodeURIComponent(id);
  if (!SESSION_ID_PATTERN.test(sessionId) || /^\.+$/.test(sessionId)) notFound();
  const row = await db.hermesSession.findUnique({
    where: { sessionId },
    select: { userId: true, lastTurnAt: true, scheduleId: true, mailMessageId: true, kind: true },
  });
  if (!row || row.userId !== user.id) notFound();
  if (row.kind === "sub") redirect(`/chat/sub/${encodeURIComponent(sessionId)}`);
  if (row.lastTurnAt !== null || row.scheduleId !== null) redirect(`/chat?session=${encodeURIComponent(sessionId)}`);

  return (
    <div className="mobile-tab-pad min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-[760px] flex-col gap-3 px-4 py-4 lg:px-7">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <Link href="/history" className="text-accent underline">
            ← 過去の会話へ戻る
          </Link>
          {isMailMessageId(row.mailMessageId) && (
            <Link href={`/mail/${encodeURIComponent(row.mailMessageId)}?back=/chat`} className="text-accent underline">
              この会話のメールを開く
            </Link>
          )}
        </div>
        <PastConversation sessionId={sessionId} />
      </div>
    </div>
  );
}
