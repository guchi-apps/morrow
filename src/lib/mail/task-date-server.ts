import { callTaskDateWriteToolJson, callToolJson, connectedServerFor, type ToolJson } from "@/lib/mcp/direct-call";

import type { MailUser } from "@/lib/mail/aide-client";
import type { MailFailureKind } from "@/lib/mail/contract";
import { addMailLink, updateLinkedTaskDate } from "@/lib/mail/link";
import type { RescheduleFields } from "@/lib/mail/suggest-core";
import { nextTaskDateValue, TASK_DATE_LABELS, taskDateTarget } from "@/lib/mail/task-date";
import { parseTaskSnapshot, type TaskSnapshot } from "@/lib/mail/tracking-task";
import { forgetTaskCaches } from "@/lib/pending/pending";

/**
 * タスクの日付を到着予定日へ合わせる（#1584）。**サーバー専用。** 利用者がシートで押したときだけ呼ぶ。持ち主の照合は呼び出し側（`applyFlow()`）。
 *
 * - 毎回タスクを読み直し、画面で見せた日付と違っていれば書かない。書くのは `taskId`・`version`・予定日か期限の1項目だけ
 * - `update_task` に冪等キーの口は無い。結果が分からない回は読み直して確かめる
 */

export type RescheduleOutcome =
  | { ok: true; status: "done" | "duplicate"; message: string }
  | { ok: false; kind: MailFailureKind | "unconfigured" | "invalid" | "failed"; message: string };

type Read = { task: TaskSnapshot; raw: Record<string, unknown> };

async function readTask(server: NonNullable<Awaited<ReturnType<typeof connectedServerFor>>>, taskId: string): Promise<Read | null> {
  try {
    const json = await callToolJson(server, "get_task", { taskId });
    const task = parseTaskSnapshot(json);
    return task ? { task, raw: json.task as Record<string, unknown> } : null;
  } catch (error) {
    console.error("[aide-bot] 日付を変えるタスクを読めなかった", error instanceof Error ? error.message : error);
    return null;
  }
}

export async function rescheduleTask(user: MailUser, messageId: string, rfcMessageId: string | null, fields: RescheduleFields): Promise<RescheduleOutcome> {
  const server = await connectedServerFor(user.id, "aide");
  if (!server) return { ok: false, kind: "unconfigured", message: "AIDEが接続されていません。設定の接続から繋いでください。" };

  const read = await readTask(server, fields.targetId);
  if (!read) return { ok: false, kind: "failed", message: "タスクを読めなかったため、変更しませんでした。時間をおいて試してください。" };
  const { task, raw } = read;
  if (task.status !== "open") return { ok: false, kind: "invalid", message: "このタスクは完了しているため、変更しませんでした。" };

  const label = TASK_DATE_LABELS[fields.field];
  // このメールにも紐づけ、控えの日付を新しい値にする（#834）。保存の失敗は本筋を止めない
  const link = async (saved: TaskSnapshot) => {
    const dateText = saved.due ?? saved.planned;
    await addMailLink(user, messageId, { kind: "task", targetId: fields.targetId, calendarId: null, title: saved.title, dateText }, "manual", rfcMessageId);
    await updateLinkedTaskDate(user.id, fields.targetId, dateText);
  };

  if (task[fields.field] === fields.date) {
    await link(task);
    return { ok: true, status: "duplicate", message: `「${task.title}」の${label}は、すでにこの日付です。このメールに紐づけました。` };
  }
  const current = taskDateTarget(task);
  if (current.field !== fields.field || current.from !== fields.from) {
    return { ok: false, kind: "invalid", message: "タスクの日付がほかで変わったため、変更しませんでした。分析し直して確かめてください。" };
  }

  let written: ToolJson | null = null;
  try {
    written = await callTaskDateWriteToolJson(server, { taskId: fields.targetId, version: task.version, field: fields.field, value: nextTaskDateValue(raw[fields.field], fields.date) });
  } catch (error) {
    console.error("[aide-bot] タスクの日付の変更に失敗した", error instanceof Error ? error.message : error);
  }
  if (written?.ok === false && written.kind === "conflict") {
    return { ok: false, kind: "failed", message: "タスクがほかで変更されたため、変更しませんでした。もう一度押してください。" };
  }
  const saved = parseTaskSnapshot(written) ?? (await readTask(server, fields.targetId))?.task;
  if (!saved || saved[fields.field] !== fields.date) {
    return { ok: false, kind: "failed", message: "変更できたことを確認できませんでした。タスクを確かめてから、もう一度押してください。" };
  }
  forgetTaskCaches(user.id);
  await link(saved);
  return { ok: true, status: "done", message: `「${saved.title}」の${label}を${Number(fields.date.slice(5, 7))}/${Number(fields.date.slice(8, 10))}に変更しました。` };
}
