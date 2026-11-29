"use client";

import { ArrowUp, Square } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { ImageAttachButton, ImageAttachThumbs, type ImageAttachments } from "@/components/hermes/image-attach";

/**
 * チャットの入力欄（#1308）。会話の上に浮かせた半透明の丸い枠で、左が写真の添付（＋）、右が送信（実行中は停止）。
 * 入力欄は文字の量に合わせて伸び、3行を超えたら中でスクロールする。
 */

/** 3行ぶん（行の高さ24px）。 */
const MAX_TEXT_HEIGHT = 72;

type Props = {
  value: string;
  onChange: (value: string) => void;
  attachments: ImageAttachments;
  /** 実行中（右のボタンは「止める」になる）。 */
  busy: boolean;
  /** 前の会話の読み込み中。送れない。 */
  restoring: boolean;
  onSend: () => void;
  onStop: () => void;
  /** 下の余白を含めた高さ。会話の末尾が隠れないように、呼び出し側が同じだけ空ける。 */
  onHeightChange: (height: number) => void;
};

export function ChatComposer({ value, onChange, attachments, busy, restoring, onSend, onStop, onHeightChange }: Props) {
  const formRef = useRef<HTMLFormElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  // 幅が変わると折り返しの行数が変わる（端末の回転・サイドバー）
  const [width, setWidth] = useState(0);
  const sendBlocked = busy || restoring;
  const empty = value.trim() === "" && attachments.items.length === 0;

  useLayoutEffect(() => {
    const element = textRef.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${Math.min(element.scrollHeight, MAX_TEXT_HEIGHT)}px`;
  }, [value, width]);

  useEffect(() => {
    const form = formRef.current;
    const text = textRef.current;
    if (!form || !text) return;
    const observer = new ResizeObserver(() => {
      onHeightChange(form.offsetHeight);
      setWidth(text.clientWidth);
    });
    observer.observe(form);
    return () => observer.disconnect();
  }, [onHeightChange]);

  return (
    <form
      ref={formRef}
      // 枠の外（下部ナビの周り）は後ろの会話を触れるようにする
      className="mobile-tab-pad-form pointer-events-none absolute inset-x-0 bottom-0 z-10 px-3 lg:px-7"
      onSubmit={(event) => {
        event.preventDefault();
        if (busy) onStop();
        else onSend();
      }}
    >
      <div className="chat-composer pointer-events-auto mx-auto max-w-[760px] rounded-[26px] p-1.5">
        <ImageAttachThumbs attachments={attachments} disabled={busy} />
        <div className="flex items-end gap-1">
          <ImageAttachButton attachments={attachments} disabled={sendBlocked} />
          <div className="min-w-0 flex-1 py-2">
            <textarea
              ref={textRef}
              aria-label="Hermesへの指示"
              value={value}
              rows={1}
              maxLength={4000}
              placeholder="指示を入力…"
              onChange={(event) => onChange(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  if (!sendBlocked) onSend();
                }
              }}
              // 16px未満にするとiOSがフォーカス時に拡大する（#166）
              className="block w-full resize-none overflow-y-auto [scrollbar-width:none] bg-transparent px-1 text-base leading-6 outline-none"
            />
          </div>
          <button
            type="submit"
            disabled={!busy && (restoring || attachments.busy || empty)}
            aria-label={busy ? "止める" : "送信"}
            title={busy ? "止める" : "送信"}
            className={`inline-flex size-10 shrink-0 items-center justify-center rounded-full text-white disabled:bg-foreground/10 disabled:text-muted ${busy ? "bg-red-600" : "bg-accent"}`}
          >
            {busy ? <Square className="size-3.5 fill-current" aria-hidden="true" /> : <ArrowUp className="size-5" aria-hidden="true" />}
          </button>
        </div>
      </div>
    </form>
  );
}
