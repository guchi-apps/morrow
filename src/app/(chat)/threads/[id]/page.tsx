import { notFound, redirect } from "next/navigation";

import { ThreadView } from "@/components/threads/thread-view";
import { threadOf } from "@/lib/chat-thread/view";
import { profileOwnerUser } from "@/lib/hermes/profile-owner";

export const metadata = { title: "テーマ" };
export const dynamic = "force-dynamic";

/** 1つのテーマの発言（#1626）。自分のテーマだけ。 */
export default async function ThreadPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await profileOwnerUser();
  if (!user) redirect("/");
  const thread = await threadOf(user.id, (await params).id);
  if (!thread) notFound();

  return <ThreadView key={thread.id} id={thread.id} title={thread.title} />;
}
