import { redirect } from "next/navigation";

import { PastConversationList } from "@/components/history/past-list";
import { profileOwnerUser } from "@/lib/hermes/profile-owner";

export const metadata = { title: "過去の会話" };
export const dynamic = "force-dynamic";

/** 会話を1本にする前の会話（#1614）。読むだけ。 */
export default async function HistoryPage() {
  const user = await profileOwnerUser();
  if (!user) redirect("/");

  return (
    <div className="mobile-tab-pad min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-3 px-4 py-6 md:px-7">
        <p className="text-xs text-muted">チャットを1本にする前の会話です。読むだけで、続きは送れません。</p>
        <PastConversationList />
      </div>
    </div>
  );
}
