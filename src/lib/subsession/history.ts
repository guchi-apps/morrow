import { hermesClient } from "@/lib/hermes/client";
import { HermesError } from "@/lib/hermes/client-core";
import { HISTORY_MAX_LIMIT } from "@/lib/hermes/contract";
import type { TimelineCursor, TimelinePage } from "@/lib/hermes/timeline-core";

/** 分けた会話（#1749）の1ページ。**サーバー専用。** 1つのHermesセッションの発言を、会話1本と同じ形で返す。 */
export async function loadSubsessionPage(sessionId: string, cursor: TimelineCursor | null): Promise<TimelinePage> {
  const before = cursor && "session" in cursor && cursor.session === sessionId ? cursor.beforeAt : undefined;
  const history = await (await hermesClient()).history(sessionId, { limit: HISTORY_MAX_LIMIT, before }).catch((error) => {
    if (error instanceof HermesError && error.kind === "no_session") return null;
    throw error;
  });
  // 古いブリッジは `before` を無視して直近を返すので、ここでも絞る
  const messages = (history?.messages ?? []).filter((m) => before === undefined || (m.at !== null && m.at < before));
  const firstAt = messages.find((m) => m.at !== null)?.at ?? null;
  return {
    entries: messages.map((message) => ({
      type: "message",
      sessionId,
      role: message.role,
      text: message.text,
      at: message.at,
      ...(message.tools?.length ? { hasToolCalls: true } : {}),
    })),
    next: history?.hasMore && firstAt !== null ? { session: sessionId, beforeAt: firstAt } : null,
    currentSessionId: sessionId,
  };
}
