"use client";

import { ArrowUp, Mic, Square } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { ImageAttachButton, ImageAttachThumbs, type ImageAttachments } from "@/components/hermes/image-attach";
import { shouldSendOnEnter } from "@/lib/enter-key";
import { joinTranscript, speechErrorMessage } from "@/lib/speech-input-core";
import { isNativeSpeech, speechInputAvailable, startSpeechInput, type SpeechSession } from "@/lib/speech-input";

/**
 * チャットの入力欄（#1308）。会話の上に浮かせた半透明の丸い枠で、左が写真の添付（＋）、右が送信。
 * 右端のボタンは常に1つで、実行中に何も入力していなければ停止、文や画像があれば同じ位置が送信になる
 * （#1743・#1757。実行中に送った分は順番待ちになる）。
 * 入力欄は文字の量に合わせて伸び、3行を超えたら中でスクロールする。
 * Enter で送るのはマウスで使う端末だけで、スマホ・タブレットでは改行になる（#1745。`enter-key.ts`）。
 * 送信の左のマイク（#1313）は、押すと聞き取り、聞き取った文字を入力欄の末尾へ足す（自動では送らない）。
 * 音声入力を使えない環境ではマイクを出さない。
 * メール本文の画面（#1341。`mail-chat.tsx`）も同じ枠を使う（添付なし・枠の上に頼み方の候補）。
 */

/** エラーの一言を出しておく時間。 */
const SPEECH_MESSAGE_MS = 5000;

type SpeechState = "idle" | "starting" | "listening";

/** 停止が出てから、押しても効かない時間。同じ位置の送信を続けて押して止めないため（#1757）。 */
const STOP_GUARD_MS = 500;

/** 3行ぶん（行の高さ24px）。 */
const MAX_TEXT_HEIGHT = 72;

type Props = {
  value: string;
  onChange: (value: string) => void;
  /** 渡さなければ添付の「＋」を出さない。 */
  attachments?: ImageAttachments;
  /** 実行中（入力が無い間は送信の代わりに「止める」を出す）。 */
  busy?: boolean;
  /** 前の会話の読み込み中。送れない。 */
  restoring: boolean;
  onSend: () => void;
  onStop?: () => void;
  label?: string;
  placeholder?: string;
  /** 枠のすぐ上に出すもの。 */
  above?: ReactNode;
  /** 入力欄・ボタンのどれかにフォーカスがあるか。 */
  onFocusChange?: (focused: boolean) => void;
  /** 下の余白を含めた高さ。会話の末尾が隠れないように、呼び出し側が同じだけ空ける。 */
  onHeightChange: (height: number) => void;
};

export function ChatComposer({
  value,
  onChange,
  attachments,
  busy = false,
  restoring,
  onSend,
  onStop,
  label = "Hermesへの指示",
  placeholder = "指示を入力…",
  above,
  onFocusChange,
  onHeightChange,
}: Props) {
  const formRef = useRef<HTMLFormElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  // 幅が変わると折り返しの行数が変わる（端末の回転・サイドバー）
  const [width, setWidth] = useState(0);
  const empty = value.trim() === "" && (attachments?.items.length ?? 0) === 0;
  const speech = useSpeechInput(value, onChange);
  const showStop = busy && empty;
  const stopShownAtRef = useRef(0);
  useLayoutEffect(() => {
    if (showStop) stopShownAtRef.current = performance.now();
  }, [showStop]);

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
    // 既定（content-box）だと下の余白だけの変化（キーボードの開閉）を拾えず、古い高さが残る（#1334）
    observer.observe(form, { box: "border-box" });
    return () => observer.disconnect();
  }, [onHeightChange]);

  return (
    <form
      ref={formRef}
      // 枠の外（下部ナビの周り）は後ろの会話を触れるようにする
      className="mobile-tab-pad-form pointer-events-none absolute inset-x-0 bottom-0 z-10 px-3 lg:px-7"
      onSubmit={(event) => {
        event.preventDefault();
        // 聞き取り中に送ったら、そこまでの文字で送る（後から届く文字は捨てる）
        speech.cancel();
        onSend();
      }}
      onFocus={() => onFocusChange?.(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) onFocusChange?.(false);
      }}
    >
      {speech.state !== "idle" || speech.message ? (
        <p
          role="status"
          className={`pointer-events-none mx-auto mb-1.5 flex max-w-[760px] items-center gap-1.5 px-3.5 text-xs ${speech.message ? "text-red-600 dark:text-red-400" : "text-muted"}`}
        >
          {speech.message ? (
            speech.message
          ) : (
            <>
              <span className="chat-mic-dot size-2 shrink-0 rounded-full bg-accent" aria-hidden="true" />
              {speech.state === "starting" ? "音声入力を準備中…" : "聞き取り中… もう一度押すと止まります"}
            </>
          )}
        </p>
      ) : null}
      {above}
      <div className="chat-composer pointer-events-auto mx-auto max-w-[760px] rounded-[26px] p-1.5">
        {attachments ? <ImageAttachThumbs attachments={attachments} disabled={false} /> : null}
        <div className="flex items-end gap-1">
          {attachments ? <ImageAttachButton attachments={attachments} disabled={restoring} /> : null}
          <div className={`min-w-0 flex-1 py-2 ${attachments ? "" : "pl-2.5"}`}>
            <textarea
              ref={textRef}
              aria-label={label}
              value={value}
              // 聞き取り中は差し込む位置がずれないよう、手での編集を止める
              readOnly={speech.state === "listening"}
              rows={1}
              maxLength={4000}
              placeholder={placeholder}
              onChange={(event) => onChange(event.target.value)}
              onKeyDown={(event) => {
                const input = { key: event.key, shiftKey: event.shiftKey, isComposing: event.nativeEvent.isComposing };
                // スマホ・タブレットでは改行にする（#1745）
                if (shouldSendOnEnter(input, window.matchMedia("(pointer: coarse)").matches)) {
                  event.preventDefault();
                  if (!restoring) {
                    speech.cancel();
                    onSend();
                  }
                }
              }}
              // 16px未満にするとiOSがフォーカス時に拡大する（#166）
              className="block w-full resize-none overflow-y-auto [scrollbar-width:none] bg-transparent px-1 text-base leading-6 outline-none"
            />
          </div>
          {speech.available ? (
            <button
              type="button"
              onClick={speech.toggle}
              disabled={restoring}
              aria-pressed={speech.state !== "idle"}
              aria-label={speech.state === "idle" ? "音声で入力" : "聞き取りを止める"}
              title={speech.state === "idle" ? "音声で入力" : "聞き取りを止める"}
              className={`inline-flex size-10 shrink-0 items-center justify-center rounded-full disabled:opacity-40 ${speech.state === "idle" ? "text-muted hover:bg-foreground/5" : "chat-mic-on bg-accent text-on-accent"}`}
            >
              <Mic className="size-5" aria-hidden="true" />
            </button>
          ) : null}
          {/* key を分ける。同じDOMを使い回すと、押している最中に type が入れ替わる */}
          {showStop ? (
            <button
              key="stop"
              type="button"
              onClick={() => {
                if (performance.now() - stopShownAtRef.current >= STOP_GUARD_MS) onStop?.();
              }}
              aria-label="止める"
              title="止める"
              className="inline-flex size-10 shrink-0 items-center justify-center rounded-full bg-red-600 text-white"
            >
              <Square className="size-3.5 fill-current" aria-hidden="true" />
            </button>
          ) : (
            <button
              key="send"
              type="submit"
              disabled={restoring || attachments?.busy || empty}
              aria-label="送信"
              title={busy ? "送信（今の返答の後に送ります）" : "送信"}
              className="inline-flex size-10 shrink-0 items-center justify-center rounded-full bg-accent text-on-accent disabled:bg-foreground/10 disabled:text-muted"
            >
              <ArrowUp className="size-5" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>
    </form>
  );
}

/** マイクの状態と、入力欄への差し込み。 */
function useSpeechInput(value: string, onChange: (value: string) => void) {
  const [available, setAvailable] = useState(false);
  const [state, setState] = useState<SpeechState>("idle");
  const [message, setMessage] = useState<string | null>(null);
  const sessionRef = useRef<SpeechSession | null>(null);
  // 押した回の番号。開始を待つ間に止めた・次を押した回を見分ける
  const runRef = useRef(0);
  const valueRef = useRef(value);
  const onChangeRef = useRef(onChange);
  useEffect(() => {
    valueRef.current = value;
    onChangeRef.current = onChange;
  });

  useEffect(() => {
    let alive = true;
    void speechInputAvailable().then((ok) => {
      if (alive) setAvailable(ok);
    });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(() => setMessage(null), SPEECH_MESSAGE_MS);
    return () => clearTimeout(timer);
  }, [message]);

  const cancel = useCallback(() => {
    runRef.current += 1;
    sessionRef.current?.cancel();
    sessionRef.current = null;
    setState("idle");
  }, []);

  // 画面を離れた・裏へ回ったらやめる（マイクを開いたままにしない）
  useEffect(() => {
    const onHidden = () => {
      if (document.visibilityState === "hidden") cancel();
    };
    document.addEventListener("visibilitychange", onHidden);
    return () => {
      document.removeEventListener("visibilitychange", onHidden);
      cancel();
    };
  }, [cancel]);

  const start = useCallback(async () => {
    const run = ++runRef.current;
    const base = valueRef.current;
    setMessage(null);
    setState("starting");
    const result = await startSpeechInput((event) => {
      if (run !== runRef.current) return;
      if (event.type === "text") {
        onChangeRef.current(joinTranscript(base, event.text));
        return;
      }
      sessionRef.current = null;
      setState("idle");
      if (event.error) setMessage(speechErrorMessage(event.error, isNativeSpeech()));
    });
    if ("error" in result) {
      if (run === runRef.current) {
        setState("idle");
        setMessage(speechErrorMessage(result.error, isNativeSpeech()));
      }
      return;
    }
    if (run !== runRef.current) {
      result.session.cancel();
      return;
    }
    sessionRef.current = result.session;
    setState("listening");
  }, []);

  const toggle = useCallback(() => {
    if (state === "idle") void start();
    else if (state === "starting") cancel();
    else sessionRef.current?.stop();
  }, [state, start, cancel]);

  return { available, state, message, toggle, cancel };
}
