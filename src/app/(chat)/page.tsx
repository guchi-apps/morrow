import { redirect } from "next/navigation";

import { PendingView } from "@/components/pending/pending-view";
import { getCurrentUser } from "@/lib/auth-user";
import { isHermesProfileOwner } from "@/lib/hermes/profile-owner";

/**
 * トップ（`/`）＝確認待ち（#1421）。いま自分が動く必要があるものを出す。以前の天気・ニュースのダッシュボード（#573）は廃止した。
 * 古い通知の `/c/<ID>` ・`/notices` もここへ転送する。中身は外のサービスを引くので、画面を先に出してクライアントで取る。
 */
export default async function PendingPage() {
  const user = await getCurrentUser();
  if (!user) {
    redirect("/login");
  }

  // 提案・記憶・スキルはHermes profileの持ち主だけ
  return <PendingView showApprovals={isHermesProfileOwner(user)} />;
}
