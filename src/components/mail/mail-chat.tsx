"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";

import { ChatComposer } from "@/components/hermes/chat-composer";
import type { SessionSummary } from "@/lib/hermes/contract";
import { saveMailChatDraft, type MailDraftHeader } from "@/lib/hermes/mail-chat-draft";
import { lastActiveLabel, sessionLabel } from "@/lib/hermes/session-list-view";
import { orderChatExamples } from "@/lib/mail/chat-examples";
import { MAIL_COMPOSER_SLOT_ID } from "@/lib/mail/composer-slot";

/**
 * メールについてHermesのチャットで頼む（#1284。#784のCodexのその場の指示を置き換えた）。
 *
 * - 入力欄はチャット画面と同じ枠（`ChatComposer`）を、本文の画面の下の置き場へ浮かせて出す（#1341）。
 *   頼み方の候補は、入力欄を使っている間だけその上に出す
 * - 送ると頼みごとを端末に控え（`mail-chat-draft.ts`。URLに本文を載せない）、`/chat?mail=<id>` へ移る。チャット画面が
 *   新しい会話として自動で送り、サーバーがメールの件名・本文・紐づけ済みの予定・タスクを添えてメールへ結ぶ
 * - 「AIの分析」カードの末尾には「このメールのチャット」（`GET /api/hermes/sessions?mail=<id>`）を並べ、押すとその会話を続きから開く
 * - Hermesのprofileの持ち主だけに出す（呼び出し側が決める）
 */

type SessionsState = { status: "loading" } | { status: "ok"; sessions: SessionSummary[]; loadedAt: number } | { status: "error"; message: string };

export function MailChat({ id, header, kinds }: { id: string; header: MailDraftHeader; kinds: readonly string[] }) {
  const [sessions, setSessions] = useState<SessionsState>({ status: "loading" });

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(`/api/hermes/sessions?mail=${encodeURIComponent(id)}`, { cache: "no-store", signal: controller.signal });
        const data = (await response.json().catch(() => null)) as { sessions?: SessionSummary[]; error?: unknown } | null;
        if (controller.signal.aborted) return;
        if (response.ok && Array.isArray(data?.sessions)) setSessions({ status: "ok", sessions: data.sessions, loadedAt: Date.now() });
        else setSessions({ status: "error", message: typeof data?.error === "string" && data.error !== "" ? data.error : "会話の一覧を読み込めませんでした。" });
      } catch {
        if (!controller.signal.aborted) setSessions({ status: "error", message: "会話の一覧を読み込めませんでした。" });
      }
    })();
    return () => controller.abort();
  }, [id]);

  const past = sessions.status === "ok" ? sessions.sessions : [];

  return (
    <>
      <MailChatComposer id={id} header={header} kinds={kinds} />

      {(sessions.status === "error" || past.length > 0) && (
        <div className="border-t border-border pt-2">
          <p className="mb-1.5 text-[0.6875rem] text-muted">🗂 このメールのチャット</p>
          {sessions.status === "error" ? (
            <p className="text-[0.6875rem] text-muted">{sessions.message}</p>
          ) : (
            <ul className="overflow-hidden rounded-[10px] border border-border">
              {past.map((session) => (
                <li key={session.sessionId} className="border-t border-border first:border-t-0">
                  <Link
                    href={`/chat?session=${encodeURIComponent(session.sessionId)}`}
                    prefetch={false}
                    className="flex items-baseline justify-between gap-2 px-3 py-2 transition-colors hover:bg-rail-active"
                  >
                    <span className="min-w-0 truncate">{sessionLabel(session.title)}</span>
                    <span className="shrink-0 text-[0.6875rem] text-muted">
                      {[sessions.status === "ok" ? lastActiveLabel(session.lastActiveAt, sessions.loadedAt) : null, `${session.messageCount}件`]
                        .filter(Boolean)
                        .join("\u3000")}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </>
  );
}

const subscribeNothing = () => () => {};
const findSlot = () => document.getElementById(MAIL_COMPOSER_SLOT_ID);

/** 置き場の親に入力欄の高さを伝え、本文の末尾が隠れないだけ下を空けさせる（`globals.css` の `.mail-detail`）。 */
function reserveComposerSpace(height: number) {
  const screen = findSlot()?.parentElement;
  if (!screen) return;
  screen.style.setProperty("--mail-composer-height", `${height}px`);
  screen.dataset.composer = "";
}

function clearComposerSpace() {
  const screen = findSlot()?.parentElement;
  if (!screen) return;
  screen.style.removeProperty("--mail-composer-height");
  delete screen.dataset.composer;
}

/** 画面の下の入力欄。 */
function MailChatComposer({ id, header, kinds }: { id: string; header: MailDraftHeader; kinds: readonly string[] }) {
  const router = useRouter();
  const slot = useSyncExternalStore(subscribeNothing, findSlot, () => null);
  const [input, setInput] = useState("");
  const [moving, setMoving] = useState(false);
  const [focused, setFocused] = useState(false);

  useEffect(() => clearComposerSpace, []);

  function start(text: string) {
    const message = text.trim();
    if (message === "" || moving) return;
    setMoving(true);
    saveMailChatDraft(id, message, header);
    router.push(`/chat?mail=${encodeURIComponent(id)}`);
  }

  if (!slot) return null;

  const examples = focused ? (
    // 折り返さず1行の横スクロール。右端をフェードさせて続きがあることを示す（#1138）
    <div
      aria-label="頼み方の候補"
      className="pointer-events-auto mx-auto mb-2 flex max-w-[760px] gap-1.5 overflow-x-auto overscroll-x-contain pb-1 [-webkit-mask-image:linear-gradient(90deg,#000_calc(100%-1.75rem),transparent)] [mask-image:linear-gradient(90deg,#000_calc(100%-1.75rem),transparent)] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
    >
      {orderChatExamples(kinds).map((example) => (
        <button
          key={example}
          type="button"
          disabled={moving}
          // 押した時点で入力欄のフォーカスが外れると、click の前に候補が消える
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => start(example)}
          className="shrink-0 whitespace-nowrap rounded-full border border-border bg-surface px-3 py-1.5 text-xs shadow-sm transition-colors hover:bg-rail-active disabled:opacity-50"
        >
          {example}
        </button>
      ))}
    </div>
  ) : null;

  return createPortal(
    <ChatComposer
      value={input}
      onChange={setInput}
      restoring={moving}
      onSend={() => start(input)}
      label="このメールについて頼みたいこと"
      placeholder="このメールについて頼む…"
      above={examples}
      onFocusChange={setFocused}
      onHeightChange={reserveComposerSpace}
    />,
    slot,
  );
}
