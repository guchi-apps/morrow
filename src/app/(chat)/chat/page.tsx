import { redirect } from "next/navigation";

import { ChatView } from "@/components/hermes/chat-view";
import { getCurrentUser } from "@/lib/auth-user";
import { SESSION_ID_PATTERN } from "@/lib/hermes/contract";
import { isHermesProfileOwner } from "@/lib/hermes/profile-owner";
import { mailHeaderFor } from "@/lib/hermes/mail-context";
import { listProposals, withMails } from "@/lib/hermes/proposals";
import { isMailMessageId } from "@/lib/mail/contract";
import { ownsHermesSession } from "@/lib/hermes/session-owner";

/**
 * チャット（#794）。Hermes Agentへ指示する窓口。会話の本文は画面のstate（と端末に覚えたセッションidからの履歴の取り直し。#929）にあり、ここで渡すのは
 * 利用者idと前の会話から残っている確認待ち（`HermesProposal`）だけ。接続状態は画面が `/api/hermes/status` で取る。
 */

export const dynamic = "force-dynamic";

export default async function ChatPage({ searchParams }: { searchParams: Promise<{ session?: string | string[]; mail?: string | string[] }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  // 共有morrow profileは持ち主だけが使える（#1181）
  if (!isHermesProfileOwner(user)) {
    return <p className="p-6 text-sm text-muted">Hermesのチャットは、profileの持ち主だけが使えます。</p>;
  }

  // 通知「Hermesの返答が届きました」から開いた会話（#1150）。自分のセッションだけ渡す（他人のid・形の違う値は無視）
  const query = await searchParams;
  const requested = query.session;
  const sessionParam = typeof requested === "string" && SESSION_ID_PATTERN.test(requested) ? requested : null;
  const openSessionId = sessionParam && (await ownsHermesSession(user.id, sessionParam).catch(() => false)) ? sessionParam : null;

  // メール本文の画面から始める会話（#1284。`/chat?mail=<id>`）。帯に出す件名を取る（持ち主の照合込み。取れなければ件名なし）
  const mailParam = typeof query.mail === "string" && isMailMessageId(query.mail) && !openSessionId ? query.mail : null;
  const startMail = mailParam ? await mailHeaderFor(user, mailParam) : null;

  const proposals = await listProposals(user.id);
  const pending = await Promise.all(
    proposals.filter((p) => p.status === "pending" || p.status === "executing" || p.status === "unknown").map((p) => withMails(user, p)),
  );

  return (
    <ChatView
      // メールから始める会話は、同じ画面のまま移ってきても新しく作り直す（#1284）
      key={startMail ? `mail:${startMail.id}` : "chat"}
      userId={user.id}
      initialPending={pending}
      openSessionId={openSessionId}
      startMail={startMail}
    />
  );
}
