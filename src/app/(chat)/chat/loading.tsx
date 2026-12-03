"use client";

import { useSearchParams } from "next/navigation";
import { useState, useSyncExternalStore } from "react";

import { MAIL_PREPARING_LABEL, PendingSend } from "@/components/hermes/pending-send";
import { Bar, PageSkeleton } from "@/components/ui/page-skeleton";
import { peekMailChatDraft } from "@/lib/hermes/mail-chat-draft";

const subscribeNothing = () => () => {};

/**
 * チャットの取得中（#881）。メールの画面から始める会話（`/chat?mail=<id>`）は、控えた頼みごとと「準備中」を先に出す（#1356）。
 * URLの `mail` と控えが一致するときだけ（別の画面から `/chat` を開いた回に、残った控えを出さない）。控えは消さない。
 */
export default function ChatLoading() {
  const mailId = useSearchParams().get("mail");
  // sessionStorageはサーバーに無いので、サーバーの描画とハイドレーションでは出さない
  const onClient = useSyncExternalStore(subscribeNothing, () => true, () => false);
  const [since] = useState(() => Date.now());
  const draft = onClient && mailId ? peekMailChatDraft(mailId) : null;

  if (mailId && draft) {
    return (
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pt-4 lg:px-7">
        <div className="mx-auto flex max-w-[760px] flex-col gap-2.5">
          <PendingSend text={draft.text} mail={{ id: mailId, subject: draft.subject, from: draft.from }} label={MAIL_PREPARING_LABEL} since={since} />
        </div>
      </div>
    );
  }

  return (
    <PageSkeleton label="チャットを読み込んでいます">
      <div className="flex flex-col gap-3" aria-hidden="true">
        <Bar className="h-14 w-[70%] rounded-2xl" />
        <Bar className="ml-auto h-10 w-[50%] rounded-2xl" />
        <Bar className="h-20 w-[78%] rounded-2xl" />
      </div>
    </PageSkeleton>
  );
}
