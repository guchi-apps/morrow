/**
 * チャットを開いたときの秘書の声かけ（#1546）の、DBにもネットワークにも触れない部分。`test/hermes-greeting.test.ts` が固定する。
 *
 * Morrowが既に取れる値（予定・今日やるタスク・雨の見通し・対応待ちの件数）を、あいさつの一言・「今日のようす」の行・
 * 頼めそうなことのチップに組み立てる。**モデルは呼ばない**（費用0・すぐ出る）。**Hermesへは送らない**（画面だけのもの）。
 *
 * 取れなかった項目は「取得できませんでした」と出し、「無い」と混ぜない（#214）。一言にも、取れた項目だけを書く。
 */

/** 予定の1件（`parseSchedule()` の `ScheduleItem` から必要な項目だけ）。 */
export type GreetingEvent = {
  kind: string;
  start: string | null;
  end: string | null;
  title: string;
  outcome: string | null;
  record: boolean;
};

export type GreetingSchedule =
  | { status: "ok"; items: GreetingEvent[]; partial: boolean }
  | { status: "unconnected" }
  | { status: "failed" };

export type GreetingTasks = { status: "ok"; count: number; first: string | null } | { status: "unconnected" } | { status: "failed" };

export type GreetingRain =
  | { status: "ok"; state: "raining" | "coming" | "dry"; label: string; place: string }
  /** 自宅の地点が無い（AIDEが返していない）。行を出さない */
  | { status: "none" }
  | { status: "failed" };

export type GreetingInput = {
  /** 日本時間の時（0〜23）と `HH:MM`。 */
  hour: number;
  clock: string;
  schedule: GreetingSchedule;
  tasks: GreetingTasks;
  rain: GreetingRain;
  /** 対応が要りそうなメールの件数（取れなければnull）。 */
  mails: number | null;
  /** 承認待ちの提案の件数（取れなければnull）。 */
  proposals: number | null;
};

export type GreetingRowKind = "schedule" | "tasks" | "rain" | "pending";

export type GreetingRow = {
  kind: GreetingRowKind;
  /** 主な文。複数行は配列。 */
  lines: string[];
  /** 添え書き（場所・内訳など）。 */
  sub: string | null;
  /** 開く画面。無ければリンクを出さない。 */
  href: string | null;
  /** 取得できなかった行（赤字にしない。灰色で「取得できませんでした」）。 */
  failed: boolean;
};

export type Greeting = {
  message: string;
  rows: GreetingRow[];
  chips: string[];
  /** 声かけを作った時刻（`HH:MM`）。会話を始めた後の「◯時点」に使う。 */
  at: string;
};

export const EVENT_LINE_MAX = 4;

/** チップの文の一覧。足すときは、秘書が答えられる文か（テスト）を確かめる。 */
export const CHIP_TEXTS = {
  todaySchedule: "今日の予定を詳しく教えて",
  umbrella: "今日は傘が要る？",
  todayTasks: "今日やるタスクを整理して",
  tomorrow: "明日の予定は？",
  shopping: "買い物リストを見せて",
  week: "今週の予定は？",
} as const;
export const CHIP_MAX = 4;
const TITLE_LIMIT = 40;
const FAILED_TEXT = "取得できませんでした";

function clip(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > TITLE_LIMIT ? `${flat.slice(0, TITLE_LIMIT)}…` : flat;
}

/** 時間帯のあいさつ。5〜10時は朝、11〜17時は昼、それ以外は夜。 */
export function salutation(hour: number): string {
  if (hour >= 5 && hour < 11) return "おはようございます";
  if (hour >= 11 && hour < 18) return "こんにちは";
  return "こんばんは";
}

/** 今日の予定として数えるもの。活動記録（実績）・中止・不参加・リマインド・タスクは数えない。 */
function isPlan(item: GreetingEvent): boolean {
  return !item.record && item.outcome === null && (item.kind === "event" || item.kind === "travel");
}

/** まだ終わっていない予定か（終日・時刻なしは残っている扱い）。`HH:MM` どうしは文字列で比べられる。 */
function isRemaining(item: GreetingEvent, clock: string): boolean {
  if (item.start === null) return true;
  return (item.end ?? item.start) >= clock;
}

function eventLine(item: GreetingEvent): string {
  return item.start === null ? `終日 ${clip(item.title)}` : `${item.start} ${clip(item.title)}`;
}

export function buildGreeting(input: GreetingInput): Greeting {
  const sentences: string[] = [];
  const rows: GreetingRow[] = [];
  const chips: string[] = [];

  // 予定
  let remaining = 0;
  if (input.schedule.status === "ok") {
    const plans = input.schedule.items.filter(isPlan);
    const left = plans.filter((item) => isRemaining(item, input.clock));
    remaining = left.length;
    const shown = left.slice(0, EVENT_LINE_MAX).map(eventLine);
    const more = left.length - shown.length;
    rows.push({
      kind: "schedule",
      lines: shown.length > 0 ? shown : [plans.length > 0 ? "今日の予定は終わりました" : "今日の予定はありません"],
      sub: [more > 0 ? `ほか${more}件` : null, input.schedule.partial ? "一部を取得できませんでした" : null].filter(Boolean).join("\u3000") || null,
      href: null,
      failed: false,
    });
  } else if (input.schedule.status === "failed") {
    rows.push({ kind: "schedule", lines: [`予定を${FAILED_TEXT}`], sub: null, href: null, failed: true });
  }

  // 今日やるタスク
  const taskCount = input.tasks.status === "ok" ? input.tasks.count : 0;
  if (input.tasks.status === "ok") {
    rows.push({
      kind: "tasks",
      lines: [input.tasks.count > 0 ? `今日やる ${input.tasks.count}件` : "今日やるタスクはありません"],
      sub: input.tasks.count > 0 && input.tasks.first ? `${clip(input.tasks.first)}${input.tasks.count > 1 ? " ほか" : ""}` : null,
      href: input.tasks.count > 0 ? "/pending" : null,
      failed: false,
    });
  } else if (input.tasks.status === "failed") {
    rows.push({ kind: "tasks", lines: [`今日やるタスクを${FAILED_TEXT}`], sub: null, href: "/pending", failed: true });
  }

  // 一言: 予定とタスク（取れたものだけ）
  const scheduleOk = input.schedule.status === "ok";
  const tasksOk = input.tasks.status === "ok";
  const passed = input.schedule.status === "ok" && input.schedule.items.filter(isPlan).length > remaining;
  const scheduleWord = remaining > 0 ? (passed ? `今日の予定は残り${remaining}件` : `今日は予定が${remaining}件`) : null;
  const taskWord = taskCount > 0 ? `今日やるタスクが${taskCount}件` : null;
  if (scheduleWord && taskWord) sentences.push(`${scheduleWord}、${taskWord}あります。`);
  else if (scheduleWord) sentences.push(`${scheduleWord}あります。`);
  else if (taskWord) sentences.push(`${taskWord}あります。`);
  else if (scheduleOk && tasksOk) sentences.push("今日はこの後の予定も、やることもありません。");

  // 雨
  if (input.rain.status === "ok") {
    rows.push({ kind: "rain", lines: [input.rain.label], sub: input.rain.place, href: "/weather", failed: false });
    if (input.rain.state === "coming") sentences.push(`${input.rain.label}の見込みです。`);
    if (input.rain.state === "raining") sentences.push(`いまは雨です（${input.rain.label}）。`);
  } else if (input.rain.status === "failed") {
    rows.push({ kind: "rain", lines: [`天気を${FAILED_TEXT}`], sub: null, href: "/weather", failed: true });
  }

  // 対応待ち（メール・承認待ちの提案）
  const pendingParts = [
    input.mails !== null && input.mails > 0 ? `対応が要りそうなメール ${input.mails}通` : null,
    input.proposals !== null && input.proposals > 0 ? `承認待ちの提案 ${input.proposals}件` : null,
  ].filter((part): part is string => part !== null);
  if (pendingParts.length > 0) {
    rows.push({ kind: "pending", lines: [pendingParts[0]], sub: pendingParts[1] ?? null, href: "/pending", failed: false });
    // 確認待ちのバッジ（記憶・スキル・失敗も数える）とは別の数なので、合計にせず内訳のまま言う
    const words = [
      input.mails !== null && input.mails > 0 ? `対応が要りそうなメールが${input.mails}通` : null,
      input.proposals !== null && input.proposals > 0 ? `承認待ちの提案が${input.proposals}件` : null,
    ].filter(Boolean);
    sentences.push(`${words.join("、")}あります。`);
  } else if (input.mails === null && input.proposals === null) {
    rows.push({ kind: "pending", lines: [`対応待ちを${FAILED_TEXT}`], sub: null, href: "/pending", failed: true });
  }

  // 頼めそうなこと（いまの状態から、合うものを先に）。**送る文だけで意味が通り、秘書が道具か添える値（#1149・#930）で
  // 答えられるものに限る**（`CHIP_TEXTS`。テストが `mentionsToday()`・`mentionsWeather()` と突き合わせる）。
  // Morrowにしか無い「対応が要りそうなメール」は送らず、行のリンク（確認待ちの画面）で案内する
  if (remaining > 0) chips.push(CHIP_TEXTS.todaySchedule);
  if (input.rain.status === "ok" && input.rain.state !== "dry") chips.push(CHIP_TEXTS.umbrella);
  if (taskCount > 0) chips.push(CHIP_TEXTS.todayTasks);
  for (const fallback of [CHIP_TEXTS.tomorrow, CHIP_TEXTS.shopping, CHIP_TEXTS.week]) {
    if (chips.length >= CHIP_MAX) break;
    chips.push(fallback);
  }

  return {
    message: [`${salutation(input.hour)}。`, ...sentences].join(""),
    rows,
    chips: chips.slice(0, CHIP_MAX),
    at: input.clock,
  };
}

/** 画面が受け取った値を確かめる（形が違えば null。古いサーバーの応答で画面を壊さない）。 */
export function readGreeting(value: unknown): Greeting | null {
  if (!value || typeof value !== "object") return null;
  const data = value as Partial<Greeting>;
  if (typeof data.message !== "string" || typeof data.at !== "string" || !Array.isArray(data.rows) || !Array.isArray(data.chips)) return null;
  const rows = data.rows.filter(
    (row): row is GreetingRow =>
      !!row &&
      typeof row === "object" &&
      Array.isArray((row as GreetingRow).lines) &&
      (row as GreetingRow).lines.every((line) => typeof line === "string") &&
      ["schedule", "tasks", "rain", "pending"].includes((row as GreetingRow).kind),
  );
  const chips = data.chips.filter((chip): chip is string => typeof chip === "string" && chip.trim() !== "");
  return { message: data.message, at: data.at, rows, chips };
}

/** 声かけを出した日（日本時間の `YYYY-MM-DD`）を端末に覚える鍵。利用者idと組で持つ。 */
export const GREETED_DAY_KEY = "morrow-greeted-day";

type DayStorage = { getItem(key: string): string | null; setItem(key: string, value: string): void };

/**
 * 今日まだ声かけを出していないか。前回の会話を開き直したときも、その日の初回だけは末尾に声かけを足す（#1546の判断）。
 * 読めない端末（プライベートブラウズなど）では毎回出す側へ倒す。
 */
export function firstOpenToday(storage: DayStorage | null, userId: string, day: string): boolean {
  try {
    const saved = JSON.parse(storage?.getItem(GREETED_DAY_KEY) ?? "null") as { userId?: unknown; day?: unknown } | null;
    return !(saved && saved.userId === userId && saved.day === day);
  } catch {
    return true;
  }
}

export function markGreetedToday(storage: DayStorage | null, userId: string, day: string): void {
  try {
    storage?.setItem(GREETED_DAY_KEY, JSON.stringify({ userId, day }));
  } catch {
    // 覚えられなくても、次に開いたとき声かけがもう一度出るだけ
  }
}
