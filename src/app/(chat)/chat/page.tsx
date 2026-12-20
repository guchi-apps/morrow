import { redirect } from "next/navigation";

import { ChatView } from "@/components/hermes/chat-view";
import { getCurrentUser } from "@/lib/auth-user";
import { threadsEnabled } from "@/lib/chat-thread/jev";
import { db } from "@/lib/db";
import { SESSION_ID_PATTERN } from "@/lib/hermes/contract";
import { isHermesProfileOwner } from "@/lib/hermes/profile-owner";
import { mailHeaderFor } from "@/lib/hermes/mail-context";
import { listProposals, withMails } from "@/lib/hermes/proposals";
import { isMailMessageId } from "@/lib/mail/contract";
import { subsessionIds } from "@/lib/subsession/store";

/**
 * チャット（#794）。Hermes Agentへ指示する窓口。会話は1本（#1614）で、本文は画面が履歴APIから取る。ここで渡すのは
 * 利用者idと残っている確認待ち（`HermesProposal`）、通知から開いた位置、メールから頼むときのメールだけ。
 */

export const dynamic = "force-dynamic";

export default async function ChatPage({ searchParams }: { searchParams: Promise<{ session?: string | string[]; at?: string | string[]; mail?: string | string[] }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  // 共有morrow profileは持ち主だけが使える（#1181）
  if (!isHermesProfileOwner(user)) {
    return <p className="p-6 text-sm text-muted">Hermesのチャットは、profileの持ち主だけが使えます。</p>;
  }

  // 通知などの `?session=`（#1150）。会話1本の中にある会話（本流・定期実行）はその位置へ移り、それより前の会話は
  // 「過去の会話」で開く（#1614）。他人のid・形の違う値は無視
  const query = await searchParams;
  const requested = query.session;
  const sessionParam = typeof requested === "string" && SESSION_ID_PATTERN.test(requested) && !/^\.+$/.test(requested) ? requested : null;
  const target = sessionParam
    ? await db.hermesSession.findUnique({ where: { sessionId: sessionParam }, select: { userId: true, lastTurnAt: true, scheduleId: true, kind: true } }).catch(() => null)
    : null;
  const owned = target && target.userId === user.id ? target : null;
  // 分けた会話（#1749）の通知は、その会話を開く
  if (sessionParam && owned?.kind === "sub") redirect(`/chat/sub/${encodeURIComponent(sessionParam)}`);
  if (sessionParam && owned && owned.lastTurnAt === null && owned.scheduleId === null) redirect(`/history/${encodeURIComponent(sessionParam)}`);
  const focusSessionId = owned ? sessionParam : null;
  // テーマの「会話の中で見る」（#1626）。その発言の時刻
  const focusAt = focusSessionId && typeof query.at === "string" && /^\d{1,15}$/.test(query.at) ? Number(query.at) : null;

  // メール本文の画面から頼む（#1284。`/chat?mail=<id>`）。添付カードの件名を取る（持ち主の照合込み。取れなければ件名なし）
  const mailParam = typeof query.mail === "string" && isMailMessageId(query.mail) && !focusSessionId ? query.mail : null;
  const startMail = mailParam ? await mailHeaderFor(user, mailParam) : null;

  // 分けた会話（#1749）の確認待ちはその会話で出す
  const proposals = await listProposals(user.id, new Date(), { except: await subsessionIds(user.id) });
  const pending = await Promise.all(
    proposals.filter((p) => p.status === "pending" || p.status === "executing" || p.status === "unknown").map((p) => withMails(user, p)),
  );

  return (
    <ChatView
      // メールから頼む回は、同じ画面のまま移ってきても作り直す（#1284）
      key={startMail ? `mail:${startMail.id}` : "chat"}
      userId={user.id}
      initialPending={pending}
      focusSessionId={focusSessionId}
      focusAt={focusAt}
      showThreads={threadsEnabled()}
      startMail={startMail}
    />
  );
}
