/**
 * 仕事の開始を合図にした、出張・年休の申請漏れの確認（#1556・#1577）の純粋な部分。DBにもネットワークにも触れない
 * （`test/secretary-work-check.test.ts`）。
 *
 * **判定の正はYoteiFlow（`workTodos()`・`GET /api/internal/work/pending`）で、Morrowは複製しない。** AIDEの読み取り道具が
 * 返した「未了の記録」を読み、重複を除いて文面にするだけ。勤務記録の中身はDBに写さない（#732）。
 *
 * 応答（`docs/external-tool-contracts.md`）:
 * `{ ok: true, records: [{ id, kind, startDate, endDate, todos: [...], path }] }`。読めない形は「取得失敗」（`null`）で、
 * 「未了なし」と混ぜない。
 */

/** 仕事の開始とみなす活動の種類（YoteiFlowの活動記録の `ref.kind`）。 */
export const WORK_KIND = "work";

/** AIDEの読み取り道具の名前。 */
export const WORK_PENDING_TOOL = "list_pending_work_records";

/** 記録の種類。`business_trip`＝出張、`annual_leave`＝年休。 */
export const WORK_RECORD_KINDS = ["business_trip", "annual_leave"] as const;
export type WorkRecordKind = (typeof WORK_RECORD_KINDS)[number];

/** 未了の種類。`pre_apply`＝事前申請が未、`post_register`＝終わった出張の事後登録が未（出張のみ）。 */
export const WORK_TODO_KINDS = ["pre_apply", "post_register"] as const;
export type WorkTodoKind = (typeof WORK_TODO_KINDS)[number];

export type PendingWorkItem = {
  /** 勤務記録のid。重複防止の鍵に使う。 */
  id: string;
  kind: WorkRecordKind;
  /** 残っている手続き（1つ以上・重複なし）。 */
  todos: WorkTodoKind[];
  /** `YYYY-MM-DD`。 */
  startDate: string;
  endDate: string;
  /** YoteiFlowで開く画面のパス（`/` 始まり）。 */
  path: string;
};

const ID_PATTERN = /^[A-Za-z0-9._:-]{1,120}$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
/** 受け取る件数の上限（暴走・取り込みすぎを避ける）。 */
const MAX_ITEMS = 20;

/** 通知の遷移先に使うパスの検査。外のオリジンへ出る形（`//`・`\`・制御文字・空白）は受け付けない。 */
export function isYoteiflowPath(value: unknown): value is string {
  if (typeof value !== "string" || !value.startsWith("/")) return false;
  if (/^\/[/\\]/.test(value)) return false;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f) return false;
  }
  return value.length <= 300;
}

/**
 * 道具の応答を読む。**形が違えば `null`（取得失敗）**——空配列は「未了なし」を意味するので、読めなかった回と混ぜない。
 * 一部の要素が壊れていても読めた分は使うが、要素があるのに1件も読めない応答も失敗にする（#1577）。
 */
export function parsePendingWork(json: unknown): PendingWorkItem[] | null {
  if (typeof json !== "object" || json === null || Array.isArray(json)) return null;
  const { ok, records } = json as Record<string, unknown>;
  if (ok === false || !Array.isArray(records)) return null;

  const items: PendingWorkItem[] = [];
  for (const raw of records.slice(0, MAX_ITEMS)) {
    if (typeof raw !== "object" || raw === null) continue;
    const row = raw as Record<string, unknown>;
    if (typeof row.id !== "string" || !ID_PATTERN.test(row.id)) continue;
    if (!(WORK_RECORD_KINDS as readonly string[]).includes(row.kind as string)) continue;
    const listed: unknown[] = Array.isArray(row.todos) ? row.todos : [];
    const todos = WORK_TODO_KINDS.filter((todo) => listed.includes(todo));
    if (todos.length === 0) continue;
    if (typeof row.startDate !== "string" || !DATE_PATTERN.test(row.startDate)) continue;
    const endDate = typeof row.endDate === "string" && DATE_PATTERN.test(row.endDate) ? row.endDate : row.startDate;
    if (!isYoteiflowPath(row.path)) continue;
    items.push({ id: row.id, kind: row.kind as WorkRecordKind, todos, startDate: row.startDate, endDate, path: row.path });
  }
  return records.length > 0 && items.length === 0 ? null : items;
}

/** 重複防止の鍵。同じ日・同じ記録・同じ未了の種類は1回だけ知らせる。 */
export function workAlertKey(dayKey: string, id: string, todo: WorkTodoKind): string {
  return `work:${dayKey}:${id}:${todo}`;
}

/** `2026-12-15` → `12/15`。 */
export function shortDate(date: string): string {
  return `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`;
}

const KIND_TEXT: Record<WorkRecordKind, string> = {
  business_trip: "出張",
  annual_leave: "年休",
};

const TODO_TEXT: Record<WorkTodoKind, string> = {
  pre_apply: "事前申請",
  post_register: "事後登録",
};

/** 1件ぶんの文（例: `12/15の出張の事前申請がまだです`）。期間なら `12/15〜12/17`。 */
export function describeItem(item: PendingWorkItem): string {
  const span = item.endDate === item.startDate ? shortDate(item.startDate) : `${shortDate(item.startDate)}〜${shortDate(item.endDate)}`;
  return `${span}の${KIND_TEXT[item.kind]}の${item.todos.map((todo) => TODO_TEXT[todo]).join("と")}がまだです`;
}

/**
 * 通知の文面。1件ならその文、複数なら件数と先頭の1件。遷移先は先頭の記録の申請画面。
 * 本文は日付・記録の種類・未了の種類だけ（出張先・メモ・金額は読んでいないので載せない）。
 */
export function composeWorkAlert(
  items: readonly PendingWorkItem[],
  origin: string,
): { title: string; body: string; url: string } | null {
  if (items.length === 0) return null;
  const first = items[0];
  const body = items.length === 1 ? describeItem(first) : `${describeItem(first)}（ほか${items.length - 1}件）`;
  const kinds = WORK_RECORD_KINDS.filter((kind) => items.some((item) => item.kind === kind));
  const title = `${kinds.map((kind) => KIND_TEXT[kind]).join("・")}の申請を確認してください`;
  return { title, body, url: `${origin.replace(/\/+$/, "")}${first.path}` };
}

/** YoteiFlowのオリジン。環境変数 `YOTEIFLOW_BASE_URL`（httpsのオリジンだけ）で変えられる。 */
export const DEFAULT_YOTEIFLOW_ORIGIN = "https://yoteiflow.gucchii.com";

export function yoteiflowOrigin(env: string | undefined): string {
  if (!env) return DEFAULT_YOTEIFLOW_ORIGIN;
  try {
    const url = new URL(env);
    return url.protocol === "https:" ? url.origin : DEFAULT_YOTEIFLOW_ORIGIN;
  } catch {
    return DEFAULT_YOTEIFLOW_ORIGIN;
  }
}
