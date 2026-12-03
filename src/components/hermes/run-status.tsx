"use client";

import { elapsedText } from "@/components/hermes/chat-items";
import { currentActivity, type ChatState } from "@/lib/hermes/stream-view";

/**
 * 実行中のターンの状況（#1358）。「まだ前の指示を実行しています」と断られても、終わるのか止まっているのか分からなかったため、
 * 開始からの経過・いま何をしているか・最後の動きからの秒数と「止める」を出す。
 *
 * 開き直した・送れなかったときにつなぎ直したターンでは常に、この画面で送ったターンでは長引いたとき（{@link SHOW_AFTER_MS}）だけ出す
 * （短い返答のたびにパネルが出入りしないように）。
 */

const SHOW_AFTER_MS = 15_000;

export function shouldShowRunStatus(chat: ChatState, now: number): boolean {
  if (!chat.running || !chat.turnStartedAt) return false;
  return chat.attached === true || now - chat.turnStartedAt >= SHOW_AFTER_MS;
}

export function RunStatus({ chat, now, onStop }: { chat: ChatState; now: number; onStop: () => void }) {
  const activity = currentActivity(chat);
  if (!activity || !chat.turnStartedAt) return null;
  const since = activity.since;
  return (
    <section
      role="status"
      aria-label="実行中の指示の状況"
      className="flex flex-col gap-1.5 rounded-2xl border border-border bg-surface px-3.5 py-3 text-sm"
    >
      <div className="flex items-center gap-2 font-medium">
        <span className="size-3 shrink-0 animate-spin rounded-full border-2 border-accent border-t-transparent" aria-hidden="true" />
        <span>{chat.attached ? "前の指示を実行中です" : "指示を実行中です"}</span>
        <span className="ml-auto shrink-0 text-xs font-normal tabular-nums text-muted">開始から {elapsedText(now - chat.turnStartedAt)}</span>
      </div>
      <div className="ml-5 grid gap-0.5 text-xs text-muted">
        <span>
          いま: <span className="font-medium text-foreground">{activity.label}</span>
          {since ? <span className="tabular-nums">（{elapsedText(now - since)}）</span> : null}
        </span>
        {chat.signalAt ? <span className="tabular-nums">最後の動き: {elapsedText(now - chat.signalAt)}前</span> : null}
      </div>
      <div className="ml-5 mt-1">
        <button
          type="button"
          onClick={onStop}
          className="rounded-lg border border-accent/50 bg-background px-3 py-0.5 text-xs text-accent"
        >
          止める
        </button>
      </div>
    </section>
  );
}
