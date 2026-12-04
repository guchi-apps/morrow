import { redirect } from "next/navigation";

import { AutoRegisterProgress } from "@/components/hermes/auto-register-progress";
import { MemoryView } from "@/components/hermes/memory-card";
import { autoRegisterForPage } from "@/lib/hermes/auto-approve";
import { hermesClient } from "@/lib/hermes/client";
import { HermesError } from "@/lib/hermes/client-core";
import { describeHermesError } from "@/lib/hermes/errors";
import { profileOwnerUser } from "@/lib/hermes/profile-owner";
import type { MemoryEntry, PendingMemory } from "@/lib/hermes/memory-core";

export const metadata = { title: "記憶" };
export const dynamic = "force-dynamic";

/** Hermesの記憶の確認・承認と、保存済みの記憶の一覧・削除（#1155）。 */
export default async function MemoryPage() {
  const user = await profileOwnerUser();
  if (!user) redirect("/");
  // 開いたときに、確認に通る案を先に登録しておく（#1362。cron・ターンの終わりを待たずに一覧へ反映する）。
  // 待つのは短時間だけで、終わらなければ今の一覧を出し、終わった時点で画面が取り直す（#1374）
  const autoRegistering = await autoRegisterForPage(user.id);

  let pending: PendingMemory[] = [];
  let entries: MemoryEntry[] = [];
  let error: string | null = null;
  try {
    const client = await hermesClient();
    [pending, entries] = await Promise.all([client.pendingMemories(), client.memoryEntries()]);
  } catch (caught) {
    // 取得できなかったことを「記憶が無い」と混ぜない
    const kind = caught instanceof HermesError ? caught.kind : "unreachable";
    console.warn(`[hermes] 記憶一覧の取得に失敗（${kind}）`, caught instanceof Error ? caught.message : String(caught));
    error = describeHermesError(kind).message;
  }

  return (
    <div className="mobile-tab-pad min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-6 md:px-7">
        {autoRegistering && !error && <AutoRegisterProgress />}
        <MemoryView pending={pending} entries={entries} error={error} autoRegister={user.hermesAutoRegister} />
      </div>
    </div>
  );
}
