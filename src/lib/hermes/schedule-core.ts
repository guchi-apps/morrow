import { dayStart, jstDayKey } from "@/lib/day-key";
import { daysToMask, isDue, jstMinuteOfDayAt, jstWeekday, maskToDays, WEEKDAYS } from "@/lib/scheduled-push-rule";

import { TURN_TIMEOUT_MS } from "./contract.ts";
import { knownToolKey, readToolKeys } from "./tool-labels.ts";

/**
 * チャットから登録する定期実行（#1363）のうち、DB・ネットワークに触れない部分。`test/hermes-schedule.test.ts` が固定する。
 * クライアント（確認カード・定期実行の画面）からもimportするので、Prismaを持ち込まない。
 */

/** 提案の道具名。AIDEの道具ではなく、Morrowが自分のDBへ登録する。 */
export const SCHEDULE_TOOL = "create_schedule";
/** 1人が持てる件数。実行ごとにサブスク枠を使う。 */
export const SCHEDULE_LIMIT = 5;
export const SCHEDULE_TITLE_MAX = 60;
export const SCHEDULE_PROMPT_MAX = 1000;

// ---- 曜日と時刻 ----

/** 「金」「月水金」「平日」「毎週金曜」・`["月","金"]`・`[1,5]` を、日→土の順の文字列（「月金」）へ。読めなければ null。 */
export function parseDaysText(raw: unknown): string | null {
  let parts: unknown[];
  if (Array.isArray(raw)) parts = raw;
  else if (typeof raw === "string") parts = [raw];
  else return null;

  const days = new Set<number>();
  for (const part of parts) {
    if (typeof part === "number" && Number.isInteger(part) && part >= 0 && part <= 6) {
      days.add(part);
      continue;
    }
    if (typeof part !== "string") return null;
    const word = part.replace(/毎週|曜日|曜|[\s,、・/]/g, "");
    if (word === "毎日") [0, 1, 2, 3, 4, 5, 6].forEach((d) => days.add(d));
    else if (word === "平日") [1, 2, 3, 4, 5].forEach((d) => days.add(d));
    else if (word === "週末" || word === "土日") [0, 6].forEach((d) => days.add(d));
    else {
      // 知らない文字が1つでも混ざる値は、一部だけを採らずに断る（「月〜金」を月と金にしない）
      const chars = [...word];
      if (chars.length === 0 || !chars.every((c) => (WEEKDAYS as readonly string[]).includes(c))) return null;
      chars.forEach((c) => days.add((WEEKDAYS as readonly string[]).indexOf(c)));
    }
  }
  if (days.size === 0) return null;
  return [...days]
    .sort((a, b) => a - b)
    .map((d) => WEEKDAYS[d])
    .join("");
}

export function maskOfDaysText(text: string): number {
  return daysToMask([...text].map((c) => (WEEKDAYS as readonly string[]).indexOf(c)));
}

export function daysTextOfMask(mask: number): string {
  return maskToDays(mask)
    .map((d) => WEEKDAYS[d])
    .join("");
}

/** 30分刻みの時刻だけを「HH:MM」で返す。ずれた時刻は丸めずに断る（利用者に選んでもらう）。 */
export function parseTimeText(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const found = /^\s*(\d{1,2}):(\d{2})\s*$/.exec(raw);
  if (!found) return null;
  const hour = Number(found[1]);
  const minute = Number(found[2]);
  if (hour > 23 || (minute !== 0 && minute !== 30)) return null;
  return timeText(hour, minute);
}

export function timeText(hour: number, minute: number): string {
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

export const TIME_OPTIONS: readonly string[] = Array.from({ length: 48 }, (_, i) => timeText(Math.floor(i / 2), (i % 2) * 30));

/** 一覧の表示（「毎日」「平日」「毎週 金」）と時刻。 */
export function ruleLabel(daysMask: number, hour: number, minute: number): string {
  const text = daysTextOfMask(daysMask);
  const days = text === "日月火水木金土" ? "毎日" : text === "月火水木金" ? "平日" : `毎週 ${[...text].join("・")}`;
  return `${days} ${timeText(hour, minute)}`;
}

/** 次に実行する時刻（日本時間の曜日・時刻）。曜日が無ければ null。 */
export function nextRunAt(daysMask: number, hour: number, minute: number, now: Date): Date | null {
  const today = jstWeekday(now);
  const todayStart = dayStart(jstDayKey(now)).getTime();
  for (let d = 0; d <= 7; d += 1) {
    if ((daysMask & (1 << ((today + d) % 7))) === 0) continue;
    if (d === 0 && hour * 60 + minute <= jstMinuteOfDayAt(now)) continue;
    return new Date(todayStart + d * 24 * 60 * 60 * 1000 + (hour * 60 + minute) * 60_000);
  }
  return null;
}

/** 日本時間の「12/4(金) 18:00」。 */
export function dateTimeLabel(at: Date): string {
  const [, month, day] = jstDayKey(at).split("-");
  const minute = jstMinuteOfDayAt(at);
  return `${Number(month)}/${Number(day)}(${WEEKDAYS[jstWeekday(at)]}) ${timeText(Math.floor(minute / 60), minute % 60)}`;
}

// ---- 実行の判定 ----

export type DueLike = { daysMask: number; hour: number; minute: number; armedAt: Date };

/** 同じ日の同じ時刻に二度実行しないための鍵（時刻を変えた日は、新しい時刻でもう一度動く）。 */
export function runKey(schedule: { hour: number; minute: number }, now: Date): string {
  return `${jstDayKey(now)} ${timeText(schedule.hour, schedule.minute)}`;
}

/** いま実行する時間か（定時のお知らせ〔#344〕と同じ: 時刻を過ぎて3時間以内・登録や変更より前の分は動かさない）。 */
export function isScheduleDue(schedule: DueLike, now: Date): boolean {
  return isDue({ ...schedule, createdAt: schedule.armedAt }, now);
}

export type RunStatus = "running" | "done" | "failed";

/** この時間を過ぎた「実行中」は、再起動などで結果が失われたとみなす。 */
export const RUN_STALE_MS = TURN_TIMEOUT_MS + 5 * 60 * 1000;
export const RUN_LOST_TEXT = "途中で止まりました（再起動などで結果が分かりません）";

export function runStateOf(
  row: { lastStatus: string | null; lastRunAt: Date | null; lastError: string | null },
  now: Date,
): { status: RunStatus | null; error: string | null } {
  if (row.lastStatus === "running") {
    const stale = !row.lastRunAt || now.getTime() - row.lastRunAt.getTime() > RUN_STALE_MS;
    return stale ? { status: "failed", error: RUN_LOST_TEXT } : { status: "running", error: null };
  }
  if (row.lastStatus === "done" || row.lastStatus === "failed") return { status: row.lastStatus, error: row.lastError };
  return { status: null, error: null };
}

// ---- 無人の回の制限 ----

/**
 * 台帳を触らないHermes組み込みの道具。**`memory`・`skill_manage` は入れない**——保留はMorrowが自動で登録しうる（#1362）ので、
 * 利用者の居ない回に外の文章（ウェブ検索など）から記憶・スキルが残らないようにする。
 * **ここと `tool-labels.ts` の読み取りに無い道具は、無人の回では中断する**（後からprofileへ足した道具を素通しにしない）。
 */
const UNATTENDED_BUILTINS = ["tool_describe", "skill_view", "skills_list", "session_search", "desktop_project", "clarify"];

const matches = (name: string, key: string) => name === key || name.endsWith(`_${key}`);

function isSafeName(name: string): boolean {
  // 提案の道具は何も実行しない
  if (matches(name, "morrow_propose_action")) return true;
  if (UNATTENDED_BUILTINS.some((key) => matches(name, key))) return true;
  const known = knownToolKey(name);
  return known !== null && readToolKeys().includes(known);
}

/**
 * 無人の回で呼んではいけない道具の名前。読み取りだけなら null。`tool_call`（中継）は呼び先を全部見て、読めなければ断る。
 */
export function blockedToolOf(name: string | undefined, rawArgs: unknown): string | null {
  if (!name) return "不明な道具";
  if (!matches(name, "tool_call")) return isSafeName(name) ? null : (knownToolKey(name) ?? name);

  let args: unknown = rawArgs;
  if (typeof args === "string") {
    try {
      args = JSON.parse(args);
    } catch {
      return name;
    }
  }
  const calls = (args as { calls?: unknown } | null | undefined)?.calls;
  if (!Array.isArray(calls) || calls.length === 0) return name;
  for (const call of calls) {
    const inner = (call as { name?: unknown } | null)?.name;
    if (typeof inner !== "string" || matches(inner, "tool_call")) return name;
    if (!isSafeName(inner)) return knownToolKey(inner) ?? inner;
  }
  return null;
}

/** 発言の先頭に添える注記（画面の履歴では落ちる）。 */
export function unattendedNote(title: string, now: Date): string {
  return [
    `これは利用者がMorrowに登録した定期実行「${title}」の自動実行です（${dateTimeLabel(now)}）。利用者は画面を見ていません。`,
    "調べて伝えるだけにしてください。予定・タスク・買い物リスト・家電などを変える道具や memory・skill_manage は呼ばず、morrow_propose_action も clarify も使いません。",
    "分からないことは前提を一言添えて進め、最後の返答は、開いてすぐ分かるように結論と根拠を短くまとめてください。",
  ].join("\n");
}
