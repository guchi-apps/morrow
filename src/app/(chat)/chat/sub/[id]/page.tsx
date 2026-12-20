import { redirect } from "next/navigation";

import { ChatView } from "@/components/hermes/chat-view";
import { getCurrentUser } from "@/lib/auth-user";
import { SESSION_ID_PATTERN } from "@/lib/hermes/contract";
import { isHermesProfileOwner } from "@/lib/hermes/profile-owner";
import { listProposals, withMails } from "@/lib/hermes/proposals";
import { findSubsession } from "@/lib/subsession/store";

/**
 * 分けた会話（#1749）。`/chat/sub/<HermesのセッションID>`。`new` は確認カードを押した直後で、
 * 端末の控え（`subsession/draft.ts`）から最初の発言を送ってから、URLを実際のidへ書き換える。
 */

export const metadata = { title: "分けた会話" };
export const dynamic = "force-dynamic";

export default async function SubsessionPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (!isHermesProfileOwner(user)) redirect("/");

  const id = decodeURIComponent((await params).id);
  if (id === "new") return <ChatView key="sub:new" userId={user.id} initialPending={[]} sub={{ sessionId: null, title: null, done: false }} />;

  if (!SESSION_ID_PATTERN.test(id) || /^\.+$/.test(id)) redirect("/chat");
  const row = await findSubsession(user.id, id);
  if (!row) redirect("/chat");
  const proposals = await listProposals(user.id, new Date(), { session: id });
  const pending = await Promise.all(
    proposals.filter((p) => p.status === "pending" || p.status === "executing" || p.status === "unknown").map((p) => withMails(user, p)),
  );
  return (
    <ChatView
      key={`sub:${id}`}
      userId={user.id}
      initialPending={pending}
      sub={{ sessionId: id, title: row.title, done: row.doneAt !== null }}
    />
  );
}
