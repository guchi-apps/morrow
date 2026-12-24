import { RECORD_CALENDAR_NAME } from "@/lib/dashboard/parse";
import { jstDayKey } from "@/lib/day-key";
import { flattenText } from "@/lib/mail/triage-core";

/**
 * メールと予定・タスクの紐づけ（#834）のうち、DB・ネットワークに触れない部分。`test/mail-link.test.ts` が固定する。
 * 紐づけは**押した操作の控え**で、台帳の記録の複製の正ではない（件名・差出人・本文は持たない。#732）。
 * クライアントからもimportするので、Prismaを持ち込まない。
 */

/** `travel` はDaySpan/YoteiFlowの移動（#1388・#1411。チャットの提案とAIの分析から紐づける。手で選ぶ画面の候補は予定とタスク）。 */
export const LINK_KINDS = ["event", "task", "travel"] as const;
export type LinkKind = (typeof LINK_KINDS)[number];
/** 作成の控え・手で選ぶ画面の候補が扱う種類（移動を含まない）。 */
export type PickerLinkKind = Exclude<LinkKind, "travel">;
export type LinkSource = "created" | "manual" | "chat";

/** DBの値を由来へ読む。知らない値は「あとから紐づけ」（#1284で `chat` を足した）。 */
export function parseLinkSource(value: string): LinkSource {
  return value === "created" || value === "chat" ? value : "manual";
}

/** DBの値を種類へ読む。知らない値は予定。 */
export function parseLinkKind(value: string): LinkKind {
  return value === "task" || value === "travel" ? value : "event";
}

export const LINK_KIND_META: Record<LinkKind, { icon: string; label: string }> = {
  event: { icon: "📅", label: "予定" },
  task: { icon: "✅", label: "タスク" },
  travel: { icon: "🚆", label: "移動" },
};

export const LINK_SOURCE_LABELS: Record<LinkSource, string> = {
  created: "メールから作成",
  manual: "あとから紐づけ",
  chat: "チャットで作成",
};

const TITLE_LIMIT = 200;
/** 紐づけ先のidとして保存できる長さ（`MailLink.targetId` の列幅）。 */
export const LINK_TARGET_ID_LIMIT = 120;
const CALENDAR_ID_LIMIT = 200;
/** 候補の画面に出す件数の上限。 */
export const CANDIDATE_MAX = 60;

export type LinkTarget = {
  kind: LinkKind;
  targetId: string;
  calendarId: string | null;
  title: string;
  dateText: string | null;
};

/** 画面・APIが扱う、紐づけ1件。 */
export type LinkView = LinkTarget & { id: string; source: LinkSource; messageId: string };

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function list(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.map(record).filter((v): v is Record<string, unknown> => v !== null) : [];
}

function text(value: unknown, limit: number): string {
  return typeof value === "string" ? flattenText(value, limit) : "";
}

/** idは文字列か整数。印字可能な文字だけ（外から来る値）。 */
function idOf(value: unknown, limit = LINK_TARGET_ID_LIMIT): string | null {
  const raw = typeof value === "number" && Number.isSafeInteger(value) ? String(value) : typeof value === "string" ? value : "";
  if (raw === "" || raw.length > limit || /[\u0000- \u007f]/.test(raw)) return null;
  return raw;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

function dateOf(value: unknown): string | null {
  return typeof value === "string" && DATE.test(value) ? value : null;
}

/**
 * タスクの期限・予定日。時刻があると `2026-12-05T15:00:00+09:00` の形で返る（YoteiFlow）ので、日本時間の日付へ直す。
 */
function taskDayOf(value: unknown): string | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T/.test(value)) return dateOf(value);
  const at = new Date(value);
  return Number.isNaN(at.getTime()) ? null : jstDayKey(at);
}

/** 外から来た紐づけ先（POSTの本文）を検証・正規化する。読めなければnull。 */
export function normalizeLinkTarget(body: Record<string, unknown> | null): LinkTarget | null {
  if (!body) return null;
  const kind = body.kind;
  if (kind !== "event" && kind !== "task" && kind !== "travel") return null;
  const targetId = idOf(body.targetId);
  if (!targetId) return null;
  const title = text(body.title, TITLE_LIMIT);
  if (!title) return null;
  const calendarId = kind === "event" ? idOf(body.calendarId, CALENDAR_ID_LIMIT) : null;
  // 予定の変更・取り消しはid＋calendarIdで名指しする。calendarIdの無い予定の紐づけは受けない
  if (kind === "event" && !calendarId) return null;
  return { kind, targetId, calendarId, title, dateText: dateOf(body.dateText) };
}

export type LinkCandidate = LinkTarget & { time: string | null; /** タスクだけ: 期限と予定日（分析が日付のずれを見る。#1584） */ due?: string | null; planned?: string | null; /** このメールに紐づけ済み（分析のプロンプト用。#1435） */ linked?: boolean };

/** `list_events` の応答から、紐づけの候補になる予定を集める（複数日。活動記録・中止は除く）。`max` は画面に出す件数の上限。 */
export function parseEventCandidates(json: unknown, max = CANDIDATE_MAX): LinkCandidate[] {
  const out: LinkCandidate[] = [];
  const root = record(json);
  if (!root || root.configured === false) return out;
  for (const day of list(root.days)) {
    const date = dateOf(day.date);
    for (const event of list(day.events)) {
      const targetId = idOf(event.id);
      const calendarId = idOf(event.calendarId, CALENDAR_ID_LIMIT);
      const title = text(event.title, TITLE_LIMIT);
      if (!targetId || !calendarId || !title) continue;
      if (event.outcome === "CANCELED") continue;
      if (text(event.calendarName, 60) === RECORD_CALENDAR_NAME) continue;
      const start = typeof event.startTime === "string" && /^\d{2}:\d{2}$/.test(event.startTime) && event.allDay !== true ? event.startTime : null;
      out.push({ kind: "event", targetId, calendarId, title, dateText: date, time: start });
      if (out.length >= max) return out;
    }
  }
  return out;
}

/** `list_events` の応答から、紐づけの候補になる移動を集める（#1411。idの返らない移動は紐づけられないので除く）。 */
export function parseTravelCandidates(json: unknown, max = CANDIDATE_MAX): LinkCandidate[] {
  const out: LinkCandidate[] = [];
  const root = record(json);
  if (!root || root.configured === false) return out;
  for (const day of list(root.days)) {
    const date = dateOf(day.date);
    for (const travel of list(day.travels)) {
      const targetId = idOf(travel.id);
      const title = text(travel.title, TITLE_LIMIT);
      if (!targetId || !title) continue;
      const time = typeof travel.startTime === "string" && /^\d{2}:\d{2}$/.test(travel.startTime) ? travel.startTime : null;
      out.push({ kind: "travel", targetId, calendarId: null, title, dateText: date, time });
      if (out.length >= max) return out;
    }
  }
  return out;
}

/**
 * AIの分析に渡す前後の期間の候補の並び（#1429）。プロンプトには件数の上限があり末尾から切れるので、タスクはそのまま先に置き、
 * 予定・移動は今日以降を近い順、過ぎた日を新しい順に並べる（切れるのは過ぎた日からになる）。
 */
export function orderCandidatesForPrompt(candidates: readonly LinkCandidate[], today: string): LinkCandidate[] {
  const tasks = candidates.filter((c) => c.kind === "task");
  const schedule = candidates.filter((c) => c.kind !== "task");
  const upcoming = schedule.filter((c) => (c.dateText ?? "") >= today).sort((a, b) => a.dateText!.localeCompare(b.dateText!));
  const past = schedule.filter((c) => (c.dateText ?? "") < today).sort((a, b) => (b.dateText ?? "").localeCompare(a.dateText ?? ""));
  return [...tasks, ...upcoming, ...past];
}

/** 候補を引く既定の期間（今日の何日前から・何日ぶん）。 */
export const CANDIDATE_WINDOW = { offsetDays: -7, days: 14 } as const;
/** 本文の日付から追加で引く日の上限。 */
export const MAIL_DATE_MAX = 6;

function shiftDay(day: string, offset: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
}

function calendarDay(year: number, month: number, day: number): string | null {
  const d = new Date(Date.UTC(year, month - 1, day));
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return null;
  return d.toISOString().slice(0, 10);
}

/**
 * 件名・本文に書かれた日付のうち、既定の期間（`CANDIDATE_WINDOW`）の外のものを拾う（#1411。1週間より先の予定も紐づけの候補にする）。
 * どの日を引くかを決めるだけで、同じ用件かどうかはAIが候補を見て判断する。年の無い日付は、今日の31日前以降でいちばん近い日。
 * 並びは今日以降を先に（書かれた順）、`MAIL_DATE_MAX` 件まで。
 */
export function mailDatesOf(source: string, today: string): string[] {
  const body = source.normalize("NFKC");
  const first = shiftDay(today, CANDIDATE_WINDOW.offsetDays);
  const last = shiftDay(first, CANDIDATE_WINDOW.days - 1);
  const min = shiftDay(today, -31);
  const max = shiftDay(today, 366);
  const found = new Set<string>();
  const pattern = /(?<![\d/.-])(?:(20\d{2})\s*[年/.-]\s*)?(\d{1,2})\s*(月|\/)\s*(\d{1,2})(?![\d/])|(?<!\d)(20\d{2})[.-](\d{1,2})[.-](\d{1,2})(?!\d)/g;
  for (const match of body.matchAll(pattern)) {
    const year = match[1] ?? match[5];
    const month = Number(match[2] ?? match[6]);
    const day = Number(match[4] ?? match[7]);
    let date: string | null;
    if (year) date = calendarDay(Number(year), month, day);
    else {
      const thisYear = Number(today.slice(0, 4));
      date = calendarDay(thisYear, month, day);
      if (!date || date < min) date = calendarDay(thisYear + 1, month, day);
    }
    if (!date || date < min || date > max || (date >= first && date <= last)) continue;
    found.add(date);
  }
  const dates = [...found];
  return [...dates.filter((d) => d >= today), ...dates.filter((d) => d < today)].slice(0, MAIL_DATE_MAX);
}

export type ScheduleTargetResult =
  | { ok: true; target: LinkTarget; time: string | null }
  /** `no_travel_id`: 移動はあるがidが返らない（AIDEが古い）。`ambiguous`: 同じidの予定が複数のカレンダーにある。 */
  | { ok: false; reason: "not_found" | "no_travel_id" | "ambiguous" };

/**
 * 1日ぶんの `list_events` の応答から、idで名指しされた予定・移動を探す（#1388。提案の値は信じず、題名・日付はこの応答から作る）。
 * 移動の `travels[].id` はAIDEが返すときだけ紐づけられる。
 */
export function findScheduleTarget(
  json: unknown,
  query: { kind: "event" | "travel"; targetId: string; calendarId: string | null; date: string },
): ScheduleTargetResult {
  const day = list(record(json)?.days).find((d) => dateOf(d.date) === query.date);
  if (!day) return { ok: false, reason: "not_found" };
  if (query.kind === "event") {
    const hits = parseEventCandidates({ days: [day] }, Infinity).filter(
      (c) => c.targetId === query.targetId && (query.calendarId === null || c.calendarId === query.calendarId),
    );
    if (hits.length === 0) return { ok: false, reason: "not_found" };
    if (hits.length > 1) return { ok: false, reason: "ambiguous" };
    const { time, ...target } = hits[0];
    return { ok: true, target, time };
  }
  const travels = list(day.travels);
  const hit = travels.find((t) => idOf(t.id) === query.targetId);
  const title = hit ? text(hit.title, TITLE_LIMIT) : "";
  if (!hit || !title) {
    return { ok: false, reason: travels.some((t) => idOf(t.id) === null) ? "no_travel_id" : "not_found" };
  }
  const time = typeof hit.startTime === "string" && /^\d{2}:\d{2}$/.test(hit.startTime) ? hit.startTime : null;
  return { ok: true, target: { kind: "travel", targetId: query.targetId, calendarId: null, title, dateText: query.date }, time };
}

export type CalendarChoice = { id: string; name: string };
const CALENDAR_CHOICE_MAX = 20;

/**
 * `list_events` の応答から、予定の保存先に選べるカレンダーを集める（#908）。専用の一覧の道具が無いので、期間内の予定が持つ
 * calendarId・calendarName から作る（予定が1件も無いカレンダーは出ない）。活動記録（実績）は除く。
 */
export function parseCalendarChoices(json: unknown): CalendarChoice[] {
  const root = record(json);
  if (!root || root.configured === false) return [];
  const seen = new Map<string, string>();
  for (const day of list(root.days)) {
    for (const event of list(day.events)) {
      const id = idOf(event.calendarId, CALENDAR_ID_LIMIT);
      const name = text(event.calendarName, 60);
      if (!id || !name || name === RECORD_CALENDAR_NAME || seen.has(id)) continue;
      seen.set(id, name);
    }
  }
  return [...seen].map(([id, name]) => ({ id, name })).slice(0, CALENDAR_CHOICE_MAX);
}

/**
 * 保存先の候補を探す期間（#1632）。`list_events` は1回14日まで（`days` 1〜14）なので、過去2週間と今日からの2週間を
 * 別々に引いて合わせる。予定のあるカレンダーしか見えないため、期間を広げて取りこぼしを減らす。
 */
export const CALENDAR_CHOICE_WINDOWS = [
  { offsetDays: -14, days: 14 },
  { offsetDays: 0, days: 14 },
] as const;

/** 2回ぶんの候補を、先に見つかった順でidの重複を除いてまとめる。 */
export function mergeCalendarChoices(lists: CalendarChoice[][]): CalendarChoice[] {
  const seen = new Set<string>();
  const out: CalendarChoice[] = [];
  for (const choice of lists.flat()) {
    if (seen.has(choice.id)) continue;
    seen.add(choice.id);
    out.push(choice);
  }
  return out;
}

/** タスクの一覧（`list_tasks`）の配列を探す。形が少し違っても読めるよう、よくある置き場所を順に見る。 */
function taskRows(json: unknown): Record<string, unknown>[] {
  const root = record(json);
  if (!root) return [];
  for (const candidate of [root.tasks, root.items, record(root.data)?.tasks, record(root.data)?.items]) {
    const rows = list(candidate);
    if (rows.length > 0) return rows;
  }
  return [];
}

/** `list_tasks` の1件（idと題名が読めたものだけ）。期限（`due`）と予定日（`planned`）は分けて持つ。 */
export type OpenTaskRow = { id: string; title: string; due: string | null; planned: string | null };

/** `list_tasks` の応答から、idと題名の読めるタスクを並び順のまま集める（件数の上限なし）。 */
export function parseTaskRows(json: unknown): OpenTaskRow[] {
  const out: OpenTaskRow[] = [];
  for (const row of taskRows(json)) {
    const id = idOf(row.taskId) ?? idOf(row.id);
    const title = text(row.title, TITLE_LIMIT) || text(row.name, TITLE_LIMIT);
    if (!id || !title) continue;
    out.push({ id, title, due: taskDayOf(row.due), planned: taskDayOf(row.planned) });
  }
  return out;
}

function taskCandidateOf(row: OpenTaskRow): LinkCandidate {
  return { kind: "task", targetId: row.id, calendarId: null, title: row.title, dateText: row.due ?? row.planned, time: null, due: row.due, planned: row.planned };
}

/** `list_tasks` の応答から、紐づけの候補になるタスクを集める。 */
export function parseTaskCandidates(json: unknown): LinkCandidate[] {
  return parseTaskRows(json).slice(0, CANDIDATE_MAX).map(taskCandidateOf);
}

/** 名指しされたタスクを `list_tasks` の複数の応答から探す。候補の件数の上限は掛けない（#1403）。 */
export function findTaskTarget(responses: unknown[], targetId: string): LinkCandidate | null {
  for (const response of responses) {
    const row = parseTaskRows(response).find((task) => task.id === targetId);
    if (row) return taskCandidateOf(row);
  }
  return null;
}

/**
 * `list_tasks` の複数の応答を1つの候補にまとめる（#1211）。同じidは1件にし、日付の近い順（日付なしは後ろ）で上限まで。
 */
export function mergeTaskCandidates(responses: unknown[]): LinkCandidate[] {
  const byId = new Map<string, LinkCandidate>();
  for (const response of responses) {
    for (const task of parseTaskCandidates(response)) byId.set(task.targetId, task);
  }
  const key = (task: LinkCandidate) => task.dateText ?? "9999-99-99";
  return [...byId.values()].sort((a, b) => key(a).localeCompare(key(b))).slice(0, CANDIDATE_MAX);
}

/** 続きがあるときの次のcursor。無ければnull。 */
export function nextTaskCursor(response: unknown): string | null {
  const root = record(response);
  return root?.hasMore === true && typeof root.nextCursor === "string" && root.nextCursor !== "" ? root.nextCursor : null;
}

/** 作成の応答（`create_event`／`create_task`）から、作ったもののidを探す。無ければnull。 */
export function createdIdFrom(kind: PickerLinkKind, json: Record<string, unknown>): { targetId: string; calendarId: string | null } | null {
  const holders = [json, record(json.event), record(json.task), record(json.data), record(json.result)].filter((h): h is Record<string, unknown> => h !== null);
  for (const holder of holders) {
    const targetId = kind === "task" ? (idOf(holder.taskId) ?? idOf(holder.id)) : (idOf(holder.eventId) ?? idOf(holder.id));
    if (!targetId) continue;
    const calendarId = kind === "event" ? (idOf(holder.calendarId, CALENDAR_ID_LIMIT) ?? idOf(json.calendarId, CALENDAR_ID_LIMIT)) : null;
    if (kind === "event" && !calendarId) continue;
    return { targetId, calendarId };
  }
  return null;
}

const norm = (v: string) => v.normalize("NFKC").replace(/\s+/g, " ").trim();

/** 作成の応答にidが無かったとき、作った予定を `list_events`（作成日の1日ぶん）から探す。タイトル・時刻が一致する1件だけ採る。 */
export function findCreatedEvent(
  scheduleJson: unknown,
  args: { title?: unknown; startTime?: unknown; endTime?: unknown },
): { targetId: string; calendarId: string } | null {
  const title = typeof args.title === "string" ? norm(args.title) : "";
  const start = typeof args.startTime === "string" ? args.startTime : null;
  const root = record(scheduleJson);
  const day = root ? list(root.days)[0] : undefined;
  if (!day || !title) return null;
  const hits = list(day.events).filter((event) => {
    if (event.outcome === "CANCELED" || norm(text(event.title, TITLE_LIMIT)) !== title) return false;
    const eventStart = event.allDay === true ? null : typeof event.startTime === "string" ? event.startTime : null;
    const eventEnd = event.allDay === true ? null : typeof event.endTime === "string" ? event.endTime : null;
    return eventStart === start && eventEnd === (typeof args.endTime === "string" ? args.endTime : null);
  });
  // 同じタイトル・時刻が複数あるときは、どれが作ったものか決められないので採らない
  if (hits.length !== 1) return null;
  const targetId = idOf(hits[0].id);
  const calendarId = idOf(hits[0].calendarId, CALENDAR_ID_LIMIT);
  return targetId && calendarId ? { targetId, calendarId } : null;
}

/** 作成の応答にidが無かったとき、作ったタスクを一覧から探す。題名（と期限）が一致する1件だけ採る。 */
export function findCreatedTask(tasksJson: unknown, title: string, due: string | null): { targetId: string } | null {
  const want = norm(title);
  const hits = parseTaskCandidates(tasksJson).filter((t) => norm(t.title) === want && (due === null || t.dateText === due));
  return hits.length === 1 ? { targetId: hits[0].targetId } : null;
}

/** 紐づけ済みの対象を候補から外すための鍵。 */
export function linkKey(kind: LinkKind, targetId: string): string {
  return `${kind}:${targetId}`;
}

/** 画面に出す紐づけ先の見出し（「✅ タスク・荷物受け取り・11/17」）。 */
export function linkTargetLabel(target: { kind: LinkKind; title: string; dateText: string | null }): string {
  const day = target.dateText ? `${Number(target.dateText.slice(5, 7))}/${Number(target.dateText.slice(8, 10))}` : null;
  return [`${LINK_KIND_META[target.kind].icon} ${LINK_KIND_META[target.kind].label}`, target.title, day].filter(Boolean).join("\u3000");
}
