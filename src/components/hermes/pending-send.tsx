"use client";

import { Loader2 } from "lucide-react";
import { useEffect, useState } from "react";

import { elapsedText, UserMessage } from "@/components/hermes/chat-items";
import { IMAGE_ONLY_TEXT } from "@/lib/hermes/image-core";
import { sentImageSrc } from "@/lib/hermes/stream-view";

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

/**
 * 秘書の処理中に送った、順番待ちの発言（#1743）。取り消すと入力欄へ戻る。実行中でないのに残っているのは
 * 自動で送らなかった回（止めた・失敗した）なので、「送る」を出す。
 */
export function QueuedSends({
  messages,
  busy,
  onCancel,
  onSend,
}: {
  messages: readonly { id: number; text: string; images: readonly { data: string }[] }[];
  busy: boolean;
  onCancel: (id: number) => void;
  onSend: () => void;
}) {
  if (messages.length === 0) return null;
  return (
    <section className="flex flex-col gap-2" aria-label="順番待ちの発言">
      {messages.map((message) => (
        <div key={message.id} className="flex flex-col gap-1">
          <div className="flex flex-col opacity-60">
            <UserMessage
              text={message.text || IMAGE_ONLY_TEXT}
              images={message.images.length || undefined}
              imageSrcs={message.images.length > 0 ? message.images.map((image) => sentImageSrc(image.data)) : undefined}
            />
          </div>
          <p className="flex items-center gap-2 self-end text-xs text-muted">
            順番待ち
            <button type="button" onClick={() => onCancel(message.id)} className="rounded-md border border-border px-2 py-0.5 text-foreground">
              取り消す
            </button>
          </p>
        </div>
      ))}
      {!busy && (
        <p role="status" className="flex flex-wrap items-center justify-end gap-2 text-xs text-muted">
          順番待ちはまだ送っていません。
          <button type="button" onClick={onSend} className="rounded-md bg-accent px-3 py-1 text-on-accent">
            送る
          </button>
        </p>
      )}
    </section>
  );
}
