"use client";

import { Loader2 } from "lucide-react";
import { useEffect, useState } from "react";

import { elapsedText, UserMessage } from "@/components/hermes/chat-items";

/**
 * 送ってから、サーバーがターンを始めるまでの表示（#1356）。自分の発言（メールから始めた会話は添付カードつき）と
 * 「準備中 N秒」を出す。チャット画面と、メールの画面から切り替わる間の読み込み中（`chat/loading.tsx`）で使う。
 * 会話の並び（`ChatState`）には入れない——送れなかった回に取り下げるだけで済むように。
 */

export const MAIL_PREPARING_LABEL = "メールを添付して準備中…";
export const SENDING_LABEL = "送信中…";

export function PendingSend({
  text,
  imageSrcs,
  mail,
  label,
  since,
}: {
  text: string;
  imageSrcs?: string[];
  mail?: { id: string; subject: string | null; from: string | null } | null;
  label: string;
  /** 送り始めた時刻（epochミリ秒）。無ければ表示した時点から数える。 */
  since?: number;
}) {
  const [started] = useState(() => since ?? Date.now());
  const [now, setNow] = useState(started);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  return (
    <>
      <UserMessage text={text} images={imageSrcs?.length} imageSrcs={imageSrcs} mail={mail} />
      <p role="status" className="flex items-center gap-1.5 self-start text-xs text-muted">
        <Loader2 className="size-3 animate-spin" aria-hidden="true" />
        {label} <span className="tabular-nums">{elapsedText(now - (since ?? started))}</span>
      </p>
    </>
  );
}
