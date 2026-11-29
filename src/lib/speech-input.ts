/**
 * チャットの音声入力（#1313）。1回押して1回聞き取るだけで、読み上げも自動送信もしない。
 *
 * iOSアプリの殻では殻の口（`morrowSpeech`。`ios/Morrow/SpeechProvider.swift`）だけを使う（WKWebViewで
 * Web Speech APIが動くかは確かめていないため、殻ではそちらへ落とさない）。ブラウザでは Web Speech API。
 * どちらも無ければ使えない（呼び出し側はマイクを出さない）。音声・文字はどこにも保存しない。
 *
 * クライアント専用。
 */

import {
  NATIVE_SPEECH_EVENT,
  NATIVE_SPEECH_HANDLER,
  readNativeSpeechEvent,
  readNativeStartReply,
  SPEECH_LIMIT_MS,
  transcriptOf,
  webSpeechErrorOf,
  type SpeechError,
  type SpeechEvent,
} from "@/lib/speech-input-core";

export type { SpeechError, SpeechEvent } from "@/lib/speech-input-core";

export type SpeechSession = {
  /** 入力を締めて最後の結果を待つ（`end` が届く）。 */
  stop: () => void;
  /** すぐやめる。以後イベントは届かない。 */
  cancel: () => void;
};

type NativeHandler = { postMessage: (body: unknown) => Promise<unknown> };

function nativeHandler(): NativeHandler | null {
  if (typeof window === "undefined") return null;
  const handlers = (window as unknown as { webkit?: { messageHandlers?: Record<string, NativeHandler | undefined> } }).webkit
    ?.messageHandlers;
  const handler = handlers?.[NATIVE_SPEECH_HANDLER];
  return handler && typeof handler.postMessage === "function" ? handler : null;
}

type WebSpeechResultEvent = { results: ArrayLike<ArrayLike<{ transcript: string }>> };
type WebSpeechRecognition = {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((event: WebSpeechResultEvent) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
};

function webSpeechConstructor(): (new () => WebSpeechRecognition) | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as Record<string, unknown>;
  const ctor = w.SpeechRecognition ?? w.webkitSpeechRecognition;
  return typeof ctor === "function" ? (ctor as new () => WebSpeechRecognition) : null;
}

/** iOSアプリの殻の中か（エラー文の出し分け用）。 */
export function isNativeSpeech(): boolean {
  return nativeHandler() !== null;
}

/** 音声入力を使えるか。許可は求めない。 */
export async function speechInputAvailable(): Promise<boolean> {
  const handler = nativeHandler();
  if (handler) {
    try {
      const reply = (await handler.postMessage({ action: "query" })) as { available?: unknown } | null;
      return reply?.available === true;
    } catch {
      // 古い殻（口が無い・答えない）。殻ではWeb Speech APIへ落とさない
      return false;
    }
  }
  return webSpeechConstructor() !== null;
}

/** 聞き取りを始める。始められなければ理由を返す。 */
export async function startSpeechInput(
  onEvent: (event: SpeechEvent) => void,
): Promise<{ session: SpeechSession } | { error: SpeechError }> {
  const handler = nativeHandler();
  if (handler) return startNative(handler, onEvent);
  const Ctor = webSpeechConstructor();
  if (!Ctor) return { error: "unavailable" };
  return startWeb(Ctor, onEvent);
}

async function startNative(
  handler: NativeHandler,
  onEvent: (event: SpeechEvent) => void,
): Promise<{ session: SpeechSession } | { error: SpeechError }> {
  // 開始の返事より先にイベントが来ても取りこぼさないよう、先に聞いておく
  const early: unknown[] = [];
  let id = 0;
  let closed = false;
  const listener = (event: Event) => {
    const detail = (event as CustomEvent).detail;
    if (id === 0) {
      early.push(detail);
      return;
    }
    deliver(detail);
  };
  const close = () => {
    closed = true;
    window.removeEventListener(NATIVE_SPEECH_EVENT, listener);
  };
  const deliver = (detail: unknown) => {
    if (closed) return;
    const event = readNativeSpeechEvent(detail, id);
    if (!event) return;
    if (event.type === "end") close();
    onEvent(event);
  };
  window.addEventListener(NATIVE_SPEECH_EVENT, listener);

  let reply: unknown;
  try {
    reply = await handler.postMessage({ action: "start" });
  } catch {
    close();
    return { error: "failed" };
  }
  const started = readNativeStartReply(reply);
  if (!started.ok) {
    close();
    return { error: started.error };
  }
  id = started.id;
  for (const detail of early.splice(0)) deliver(detail);

  return {
    session: {
      stop: () => {
        if (!closed) void handler.postMessage({ action: "stop" }).catch(() => undefined);
      },
      cancel: () => {
        if (closed) return;
        close();
        void handler.postMessage({ action: "cancel" }).catch(() => undefined);
      },
    },
  };
}

function startWeb(
  Ctor: new () => WebSpeechRecognition,
  onEvent: (event: SpeechEvent) => void,
): Promise<{ session: SpeechSession } | { error: SpeechError }> {
  const recognition = new Ctor();
  recognition.lang = "ja-JP";
  recognition.interimResults = true;
  // 話し終えて間が空いたら止まる（連続にしない。iOSのSafariでは連続が不安定だった。#164）
  recognition.continuous = false;

  let closed = false;
  let heard = "";
  let error: SpeechError | null = null;
  const limit = setTimeout(() => recognition.stop(), SPEECH_LIMIT_MS);
  const close = () => {
    closed = true;
    clearTimeout(limit);
    recognition.onresult = null;
    recognition.onerror = null;
    recognition.onend = null;
  };

  recognition.onresult = (event) => {
    if (closed) return;
    heard = transcriptOf(event.results);
    onEvent({ type: "text", text: heard });
  };
  recognition.onerror = (event) => {
    error = webSpeechErrorOf(event.error);
  };
  recognition.onend = () => {
    if (closed) return;
    close();
    const reason = error ?? (heard.trim() === "" ? "no_speech" : undefined);
    onEvent(reason ? { type: "end", error: reason } : { type: "end" });
  };

  try {
    recognition.start();
  } catch {
    close();
    return Promise.resolve({ error: "failed" });
  }
  return Promise.resolve({
    session: {
      stop: () => {
        if (!closed) recognition.stop();
      },
      cancel: () => {
        if (closed) return;
        close();
        recognition.abort();
      },
    },
  });
}
