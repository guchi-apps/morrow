/**
 * タスクの日付を到着予定日へ合わせる（#1584）うち、DB・ネットワークに触れない部分。`test/mail-task-date.test.ts` が固定する。
 * クライアントからもimportする。
 */

export type TaskDateField = "planned" | "due";

export const TASK_DATE_LABELS: Record<TaskDateField, string> = { planned: "予定日", due: "期限" };

/** 書き換える項目: 予定日があれば予定日、期限だけなら期限、どちらも無ければ予定日。`from` は今の値（`YYYY-MM-DD`）。 */
export function taskDateTarget(task: { due?: string | null; planned?: string | null }): { field: TaskDateField; from: string | null } {
  if (task.planned) return { field: "planned", from: task.planned };
  if (task.due) return { field: "due", from: task.due };
  return { field: "planned", from: null };
}

/** `update_task` へ渡す値。今の値に時刻（`T15:00:00+09:00`）があれば残し、日付だけを差し替える。 */
export function nextTaskDateValue(current: unknown, date: string): string {
  const time = typeof current === "string" ? /^\d{4}-\d{2}-\d{2}(T[\d:.]+\+09:00)$/.exec(current) : null;
  return time ? `${date}${time[1]}` : date;
}
