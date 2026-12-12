import { db } from "@/lib/db";
import { modelFor } from "@/lib/chat-model-server";
import { runLlmRecorded } from "@/lib/llm/run";

import { hermesClient } from "./client";
import { typedMessages } from "./prompt-attachment";
import { parseWorkNoteReply, buildWorkNotePrompt, type NoteMessage } from "./work-note-core";

/**
 * 作業メモ（#1564）のDBと要約の生成。**サーバー専用。** 純粋部分は `work-note-core.ts`。
 *
 * 持つのは要約の本文だけ（利用者ごとに1行。#732の例外。区切りのたびに上書きし、30日更新が無ければ削除する）。
 * 生成はCodex（用途「メールの判定」のモデル・機能 `hermes_worknote`）。失敗しても会話は止めない（今の作業メモのまま続ける）。
 */

const TIMEOUT_MS = 90_000;
/** 更新が無いまま残す期間。 */
export const WORK_NOTE_KEEP_DAYS = 30;

export async function getWorkNote(userId: string): Promise<string | null> {
  try {
    const row = await db.chatWorkNote.findUnique({ where: { userId }, select: { body: true } });
    return row?.body && row.body.trim() !== "" ? row.body : null;
  } catch (error) {
    console.error("[aide-bot] 作業メモを読めなかった", error instanceof Error ? error.message : error);
    return null;
  }
}

export async function saveWorkNote(userId: string, body: string): Promise<void> {
  await db.chatWorkNote.upsert({ where: { userId }, create: { userId, body }, update: { body } });
}

/** 30日更新の無い作業メモを削除する（`/api/mail/cron` の末尾から）。 */
export async function pruneWorkNotes(now: Date = new Date()): Promise<number> {
  const before = new Date(now.getTime() - WORK_NOTE_KEEP_DAYS * 24 * 60 * 60 * 1000);
  return (await db.chatWorkNote.deleteMany({ where: { updatedAt: { lt: before } } })).count;
}

export interface RollResult {
  /** 区切った直後の発言へ添える、直近の発言（会話の本文。保存しない）。履歴を読めなければnull。 */
  recent: NoteMessage[] | null;
  /** 作業メモを更新できたか。 */
  updated: boolean;
}

/**
 * 区切る直前のセッションを要約して作業メモを更新する。履歴を読めない・要約に失敗した回も例外を投げず、
 * 前の作業メモのまま続ける（`updated: false`）。
 */
export async function rollWorkNote(userId: string, oldSessionId: string): Promise<RollResult> {
  let messages: NoteMessage[];
  try {
    const history = await (await hermesClient()).history(oldSessionId, { limit: 100 });
    messages = typedMessages(history.messages);
  } catch (error) {
    console.error("[aide-bot] 区切る会話の履歴を読めなかった", error instanceof Error ? error.message : error);
    return { recent: null, updated: false };
  }
  const recent = messages.slice(-6);
  if (messages.length === 0) return { recent, updated: false };
  try {
    const result = await runLlmRecorded({
      userId,
      feature: "hermes_worknote",
      label: "会話の作業メモ",
      model: await modelFor(userId, "mail"),
      prompt: buildWorkNotePrompt(await getWorkNote(userId), messages),
      timeoutMs: TIMEOUT_MS,
    });
    const note = parseWorkNoteReply(result.messages.at(-1) ?? result.text);
    if (!note) {
      console.error("[aide-bot] 作業メモの返答を読めなかった（保存しない）");
      return { recent, updated: false };
    }
    await saveWorkNote(userId, note);
    return { recent, updated: true };
  } catch (error) {
    console.error("[aide-bot] 作業メモの要約に失敗した", error instanceof Error ? error.message : error);
    return { recent, updated: false };
  }
}
