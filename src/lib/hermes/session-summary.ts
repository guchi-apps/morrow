import { modelFor } from "@/lib/chat-model-server";
import { runLlmRecorded } from "@/lib/llm/run";
import { findSubsession, renameSubsession } from "@/lib/subsession/store";

import { hermesClient } from "./client";
import { typedMessages } from "./prompt-attachment";
import { buildSummaryPrompt, parseSummaryReply, shouldSummarize } from "./session-summary-core";

/**
 * 会話の題名を会話全体の要約で付け直す（#1347）。**サーバー専用。**
 *
 * ターンの終わり（`/api/hermes/turns` の中継が `message.complete` を処理した回）に、待たずに起動する。
 * 履歴API（#752）で発言を読み、Codex（用途「メールの判定」のモデル・機能 `hermes_title`）で見出しを作り、
 * ブリッジの `PUT /sessions/<id>/title` でHermesのセッションの題名にする。**題名・発言はMorrowに保存しない。**
 * 例外は分けた会話（#1749）の題名で、日程などが決まるのに合わせて行の題名も付け直す（#1783）。
 * 失敗（古いブリッジ・Codexの失敗・形の違う返答）は黙って今の題名のままにする（ログのみ）。
 */

const TIMEOUT_MS = 90_000;
/** 利用者ごとに同時に走らせるのは1本。 */
const running = new Set<string>();
/** 履歴が長くて往復数を数えきれない会話で、続けて要約しないための間隔（プロセス内）。 */
const LONG_SESSION_INTERVAL_MS = 10 * 60 * 1000;
const lastLong = new Map<string, number>();

export function summarizeSessionTitleSoon(userId: string, sessionId: string): void {
  if (running.has(userId)) return;
  running.add(userId);
  void summarizeSessionTitle(userId, sessionId)
    .catch((error) => console.error("[aide-bot] 会話の題名の要約に失敗した", error instanceof Error ? error.message : error))
    .finally(() => running.delete(userId));
}

async function summarizeSessionTitle(userId: string, sessionId: string): Promise<void> {
  const client = await hermesClient();
  const history = await client.history(sessionId, { limit: 100 });
  const userTurns = history.messages.filter((m) => m.role === "user").length;
  if (history.hasMore) {
    // 100件に収まらない長い会話は往復数が分からない。一定間隔で付け直す
    const key = `${userId}:${sessionId}`;
    if (Date.now() - (lastLong.get(key) ?? 0) < LONG_SESSION_INTERVAL_MS) return;
    lastLong.set(key, Date.now());
  } else if (!shouldSummarize(userTurns)) {
    return;
  }

  const sub = await findSubsession(userId, sessionId);
  const result = await runLlmRecorded({
    userId,
    feature: "hermes_title",
    label: "会話の題名",
    model: await modelFor(userId, "mail"),
    prompt: buildSummaryPrompt(typedMessages(history.messages), sub?.title),
    timeoutMs: TIMEOUT_MS,
  });
  const title = parseSummaryReply(result.messages.at(-1) ?? result.text);
  if (!title) {
    console.error("[aide-bot] 会話の題名の返答を読めなかった");
    return;
  }
  // Hermes側の付け替えが失敗しても、画面に出す題名は変える
  if (sub) await renameSubsession(userId, sessionId, title);
  await client.setSessionTitle(sessionId, title);
}
