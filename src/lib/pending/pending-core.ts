/**
 * 確認待ちの画面（#1421）の、DBにもネットワークにも触れない部分。`test/pending.test.ts` が固定する。
 */
import { dayLabel, jstDayKey } from "../day-key.ts";
import { parseTaskRows, type OpenTaskRow } from "../mail/link-core.ts";

export type TodayTask = { id: string; title: string; note: string; overdue: boolean };

export type TodayTasksView =
  | { status: "ok"; tasks: TodayTask[] }
  | { status: "unconnected" }
  | { status: "failed" };

/**
 * 時刻のある期限・予定日は `2026-12-05T15:00:00+09:00` の形で返る（YoteiFlow）。`parseTaskRows()` は
 * 日付だけを読むので、先に日本時間の日付へ直す。直さないと時刻のあるタスクが「期限なし」になって漏れる。
 */
function withDayKeys(response: unknown): unknown {
  const root = response && typeof response === "object" ? (response as Record<string, unknown>) : null;
  if (!root || !Array.isArray(root.tasks)) return response;
  const day = (value: unknown) => {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T/.test(value)) return value;
    const at = new Date(value);
    return Number.isNaN(at.getTime()) ? value : jstDayKey(at);
  };
  return {
    ...root,
    tasks: root.tasks.map((task: unknown) =>
      task && typeof task === "object" ? { ...task, due: day((task as Record<string, unknown>).due), planned: day((task as Record<string, unknown>).planned) } : task,
    ),
  };
}

/**
 * 今日やるタスクか。期限があれば期限だけで決める（今日か過ぎている）。期限が無ければ予定日が今日か過ぎている
 * （予定日だけの受け取りタスクを漏らさない）。`YYYY-MM-DD` どうしは文字列で比べられる。
 */
function dueDay(task: OpenTaskRow, today: string): string | null {
  const day = task.due ?? task.planned;
  return day !== null && day <= today ? day : null;
}

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

function noteOf(task: OpenTaskRow, day: string, today: string): string {
  const late = daysBetween(day, today);
  if (task.due !== null) return late === 0 ? "今日が期限" : `期限 ${dayLabel(day)}・${late}日超過`;
  return late === 0 ? "予定日 今日" : `予定日 ${dayLabel(day)}`;
}

/** `list_tasks` の複数の応答（`dateField` 3通り）を、idで1件にまとめて今日やるものだけを古い順に並べる。 */
export function todayTasks(responses: unknown[], today: string): TodayTask[] {
  const byId = new Map<string, OpenTaskRow>();
  for (const response of responses) {
    for (const row of parseTaskRows(withDayKeys(response))) byId.set(row.id, row);
  }
  return [...byId.values()]
    .flatMap((task) => {
      const day = dueDay(task, today);
      return day === null ? [] : [{ task, day }];
    })
    .sort((a, b) => a.day.localeCompare(b.day))
    .map(({ task, day }) => ({
      id: task.id,
      title: task.title,
      note: noteOf(task, day, today),
      overdue: task.due !== null && day < today,
    }));
}

/** 確認待ちとして出す提案の状態（チャットの「前の会話から」と同じ）。 */
export function isOpenProposal(status: string): boolean {
  return status === "pending" || status === "executing" || status === "unknown";
}

/**
 * 件数バッジの数。`null` は取れなかった種類で、0とは混ぜない——取れた分が0で取れなかった種類があれば
 * `null`（バッジを前の表示のままにする）。
 */
export function pendingTotal(counts: (number | null)[]): number | null {
  const known = counts.reduce<number>((sum, count) => sum + (count ?? 0), 0);
  return known === 0 && counts.includes(null) ? null : known;
}

/** `complete_task` の冪等キー。版を含めるので、未完了へ戻した後の完了は別の操作になる。 */
export function completeTaskKey(taskId: string, version: string): string {
  return `morrow-complete:${taskId}:${version}`.replace(/[^!-~]/g, "").slice(0, 191);
}
