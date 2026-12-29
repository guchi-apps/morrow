/**
 * 確認待ちの画面（#1421）の、DBにもネットワークにも触れない部分。`test/pending.test.ts` が固定する。
 */
import { dayLabel } from "../day-key.ts";
import { parseTaskRows, type OpenTaskRow } from "../mail/link-core.ts";

export type TodayTask = { id: string; title: string; note: string; overdue: boolean };

export type TodayTasksView =
  | { status: "ok"; tasks: TodayTask[] }
  | { status: "unconnected" }
  | { status: "failed" };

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
  if (task.due !== null) return late === 0 ? "今日が期限" : `期限 ${dayLabel(day)}（${late}日超過）`;
  return late === 0 ? "予定日 今日" : `予定日 ${dayLabel(day)}`;
}

/** `list_tasks` の複数の応答（`dateField` 3通り）を、idで1件にまとめて今日やるものだけを古い順に並べる。 */
export function todayTasks(responses: unknown[], today: string): TodayTask[] {
  const byId = new Map<string, OpenTaskRow>();
  for (const response of responses) {
    for (const row of parseTaskRows(response)) byId.set(row.id, row);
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

// ---- メールで対応する（#1422） ----

/** 載せる提案の種類。サブスク一覧を開く・発送状況の追跡だけのメールは載せない（画面が埋まるため）。 */
export const PENDING_MAIL_KINDS = ["task", "event", "payment", "link", "note", "reschedule"] as const;
type PendingMailKind = (typeof PENDING_MAIL_KINDS)[number];

const PENDING_MAIL_LABELS: Record<PendingMailKind, string> = {
  task: "タスクにする",
  event: "予定にする",
  payment: "家計簿へ取り込む",
  link: "予定・タスクに紐づける",
  note: "メモに残す",
  reschedule: "タスクの日付を変更",
};

/** 受信からこの日数以内のメールだけを載せる。 */
export const PENDING_MAIL_DAYS = 14;
/** 受信トレイの一覧を最大何ページ引くか（1ページ25通）。 */
export const PENDING_MAIL_PAGES = 3;
/** 画面に出す最大件数（除外した後に掛ける）。 */
export const PENDING_MAIL_MAX = 20;

/** 分析から読む部分だけ（`MailAnalysis` の一部）。 */
export type PendingAnalysis = {
  suggest: { recommended: string | null; suggestions: { kind: string; fields: unknown }[] };
  withdrawal: { amount: number; date: string | null } | null;
};

/** `todos` は「やること」の文（先頭の数件）、`more` は載せきれなかった件数。 */
export type PendingMailAction = { labels: string[]; todos: string[]; more: number };

/** 「やること」を一覧に出す件数。 */
export const PENDING_TODO_MAX = 2;

/** 画面へ返す1通。件名・差出人は応答にだけ載せ、Morrowには残さない（#732）。 */
export type PendingMail = {
  id: string;
  /** 一覧の見出し。外国語の件名で訳があれば日本語訳。 */
  title: string;
  /** 訳を見出しにしたときだけ、元の件名。 */
  originalSubject: string | null;
  /** メールの内容の説明（分析の要約）。 */
  summary: string;
  from: string;
  receivedAt: number | null;
  labels: string[];
  todos: string[];
  more: number;
  key: string;
};

export type PendingMailView =
  | { status: "ok"; mails: PendingMail[]; partial: boolean }
  | { status: "failed" };

function fieldOf(fields: unknown, key: string): string | null {
  const value = fields && typeof fields === "object" ? (fields as Record<string, unknown>)[key] : null;
  return typeof value === "string" ? value : null;
}

/** 一覧の見出し。かなを含む件名は日本語なので、訳があっても元の件名を出す。 */
export function pendingMailTitle(subject: string, subjectJa: string | null): { title: string; originalSubject: string | null } {
  const original = subject.trim();
  if (subjectJa && original && subjectJa !== original && !/[\u3041-\u30ff]/.test(original)) return { title: subjectJa, originalSubject: original };
  return { title: original || "（件名なし）", originalSubject: null };
}

function monthDay(date: string): string {
  return `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`;
}

/** 提案1件を「何をするか」の文にする。材料が足りなければ処理の名前だけ。 */
function todoOf(kind: PendingMailKind, fields: unknown): string {
  const title = fieldOf(fields, "title");
  const label = PENDING_MAIL_LABELS[kind];
  switch (kind) {
    case "task": {
      const due = fieldOf(fields, "due");
      return title ? `${title}${due ? `（期限 ${monthDay(due)}）` : ""}` : label;
    }
    case "event": {
      const date = fieldOf(fields, "date");
      const when = date ? [monthDay(date), fieldOf(fields, "startTime")].filter(Boolean).join(" ") : null;
      return title ? `予定に登録する: ${title}${when ? `（${when}）` : ""}` : label;
    }
    case "payment": {
      const payee = fieldOf(fields, "place") || fieldOf(fields, "name");
      const amount = fields && typeof fields === "object" ? (fields as Record<string, unknown>).amount : null;
      const detail = [payee, typeof amount === "number" ? `${amount.toLocaleString("ja-JP")}円` : null].filter(Boolean).join(" ");
      return detail ? `${label}: ${detail}` : label;
    }
    case "link":
      return title ? `「${title}」にこのメールを紐づける` : label;
    case "note":
      return title ? `「${title}」にメモを残す` : label;
    case "reschedule": {
      const date = fieldOf(fields, "date");
      const field = fieldOf(fields, "field") === "due" ? "期限" : "予定日";
      return title && date ? `「${title}」の${field}を${monthDay(date)}に変える` : label;
    }
  }
}

function isPendingKind(kind: string): kind is PendingMailKind {
  return (PENDING_MAIL_KINDS as readonly string[]).includes(kind);
}

/**
 * このメールで利用者が動く必要のある処理の名前（おすすめを先頭に）。無ければ null。
 * 予定の日・引き落とし日が過ぎたものは数えない（タスクは期限を過ぎても残す——まだやっていないため）。
 */
export function pendingMailAction(analysis: PendingAnalysis, today: string): PendingMailAction | null {
  const items: { kind: PendingMailKind; fields: unknown }[] = [];
  for (const suggestion of analysis.suggest.suggestions) {
    if (!isPendingKind(suggestion.kind)) continue;
    if (suggestion.kind === "event" || suggestion.kind === "note") {
      const date = fieldOf(suggestion.fields, suggestion.kind === "event" ? "date" : "dateText");
      if (date !== null && date < today) continue;
    }
    items.push({ kind: suggestion.kind, fields: suggestion.fields });
  }
  const recommended = analysis.suggest.recommended;
  items.sort((a, b) => Number(b.kind === recommended) - Number(a.kind === recommended));
  const labels = [...new Set(items.map((item) => PENDING_MAIL_LABELS[item.kind]))];
  const todos = [...new Set(items.map((item) => todoOf(item.kind, item.fields)))];
  const withdrawal = analysis.withdrawal;
  if (withdrawal && (withdrawal.date === null || withdrawal.date >= today)) {
    const day = withdrawal.date ? monthDay(withdrawal.date) : null;
    labels.unshift(day ? `引き落とし ${day}` : "引き落とし前の確認");
    todos.unshift(`${day ? `${day}の` : ""}引き落とし ${withdrawal.amount.toLocaleString("ja-JP")}円に備えて残高を確認する`);
  }
  if (labels.length === 0) return null;
  return { labels, todos: todos.slice(0, PENDING_TODO_MAX), more: Math.max(0, todos.length - PENDING_TODO_MAX) };
}

// ---- 印の鍵（#1422） ----

export const DISMISSAL_RETENTION_DAYS = 30;

export const dismissalKeys = {
  mail: (messageId: string) => `mail:${messageId}`,
  proposal: (id: string) => `proposal:${id}`,
  /** 最後の実行の時刻を含める。「確認した」の後の次の失敗は別の印になる。 */
  schedule: (id: string, lastRunAt: Date) => `schedule:${id}:${lastRunAt.getTime()}`,
  action: (id: string) => `action:${id}`,
  /** 電気・ガスの請求の取込の不調（#1855）。続いている失敗・停止ごとに別の印。 */
  utility: (id: string) => `utility:${id}`,
};

const KEY_PATTERN = /^(mail|proposal|schedule|action|utility):[!-~]{1,395}$/;

/** 画面から送られた鍵の形。種類の外・制御文字・長すぎる値は受け付けない。 */
export function isDismissalKey(value: unknown): value is string {
  return typeof value === "string" && value.length <= 400 && KEY_PATTERN.test(value);
}

// ---- うまくいかなかった（#1422） ----

/** 提案・定期実行の失敗を出す期間。 */
export const FAILURE_DAYS = 7;
/** Hermesの自動の書き込みの失敗を出す期間（チャットで知らされている分、短く）。 */
export const AUTO_ACTION_FAILURE_DAYS = 3;

export type PendingFailure = {
  key: string;
  title: string;
  note: string;
  at: string;
  /** 続きを見られる画面があるときだけ。 */
  link?: { href: string; label: string };
};

/** 提案の結果を「うまくいかなかった」として読む。対象外は null。 */
export function proposalFailureNote(status: string, outcome: string | null): string | null {
  if (status === "failed") return "失敗しました";
  if (status === "expired" && outcome === "unknown_expired") return "結果が分からないまま期限が切れました";
  return null;
}
