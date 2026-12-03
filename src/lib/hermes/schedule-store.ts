import { db } from "@/lib/db";
import type { FieldValues, ToolOutcome } from "@/lib/hermes/proposal-core";
import {
  daysTextOfMask,
  maskOfDaysText,
  nextRunAt,
  parseDaysText,
  parseTimeText,
  ruleLabel,
  runStateOf,
  SCHEDULE_LIMIT,
  SCHEDULE_PROMPT_MAX,
  SCHEDULE_TITLE_MAX,
  timeText,
} from "@/lib/hermes/schedule-core";
import type { ScheduleView } from "@/lib/hermes/schedule-view";

/** 定期実行（#1363）の保存。**サーバー専用。** 実行は `schedule.ts`。どの操作も `userId` で持ち主に絞る。 */

/** 確認カードの承認から登録する。値は `buildToolArgs()` が検証済み。同じ提案からは1件だけ。 */
export async function createScheduleFromProposal(userId: string, proposalId: string, values: FieldValues, now: Date): Promise<ToolOutcome> {
  const failed = (code: string): ToolOutcome => ({ kind: "failed", code, targetId: null, reason: null });
  const days = parseDaysText(values.days);
  const time = parseTimeText(values.time);
  const title = typeof values.title === "string" ? values.title.slice(0, SCHEDULE_TITLE_MAX) : "";
  const prompt = typeof values.prompt === "string" ? values.prompt.slice(0, SCHEDULE_PROMPT_MAX) : "";
  if (!days || !time || !title || !prompt) return failed("error");
  const daysMask = maskOfDaysText(days);
  const [hour, minute] = time.split(":").map(Number) as [number, number];
  const done: ToolOutcome = { kind: "done", code: "scheduled", targetId: nextRunAt(daysMask, hour, minute, now)?.toISOString() ?? null, reason: null };

  if (await db.hermesSchedule.findUnique({ where: { proposalId } })) return done;
  if ((await db.hermesSchedule.count({ where: { userId } })) >= SCHEDULE_LIMIT) return failed("scheduleLimit");
  await db.hermesSchedule.create({ data: { userId, proposalId, title, prompt, daysMask, hour, minute, armedAt: now } });
  return done;
}

export async function listScheduleViews(userId: string, now = new Date()): Promise<ScheduleView[]> {
  const rows = await db.hermesSchedule.findMany({ where: { userId }, orderBy: [{ hour: "asc" }, { minute: "asc" }, { createdAt: "asc" }] });
  return rows.map((row) => {
    const state = runStateOf(row, now);
    const next = row.enabled ? nextRunAt(row.daysMask, row.hour, row.minute, now) : null;
    return {
      id: row.id,
      title: row.title,
      prompt: row.prompt,
      days: daysTextOfMask(row.daysMask),
      time: timeText(row.hour, row.minute),
      enabled: row.enabled,
      rule: ruleLabel(row.daysMask, row.hour, row.minute),
      nextRunAt: next?.toISOString() ?? null,
      lastRunAt: row.lastRunAt?.toISOString() ?? null,
      lastStatus: state.status,
      lastError: state.error,
      lastSessionId: row.lastSessionId,
    };
  });
}

export type ScheduleChange = { title?: unknown; prompt?: unknown; days?: unknown; time?: unknown; enabled?: unknown };

/** 編集・オン／オフ。曜日・時刻の変更と再開では `armedAt` を取り直す（過ぎた時刻の分を直後に動かさない）。 */
export async function updateSchedule(userId: string, id: string, change: ScheduleChange, now = new Date()): Promise<{ ok: true } | { ok: false; status: number; message: string }> {
  const invalid = (message: string) => ({ ok: false as const, status: 400, message });
  const row = await db.hermesSchedule.findFirst({ where: { id, userId } });
  if (!row) return { ok: false, status: 404, message: "定期実行が見つかりません。" };

  const data: { title?: string; prompt?: string; daysMask?: number; hour?: number; minute?: number; enabled?: boolean; armedAt?: Date } = {};
  if (change.title !== undefined) {
    const title = typeof change.title === "string" ? change.title.replace(/\s+/g, " ").trim() : "";
    if (title === "" || title.length > SCHEDULE_TITLE_MAX) return invalid(`名前は1〜${SCHEDULE_TITLE_MAX}文字で入力してください。`);
    data.title = title;
  }
  if (change.prompt !== undefined) {
    const prompt = typeof change.prompt === "string" ? change.prompt.trim() : "";
    if (prompt === "" || prompt.length > SCHEDULE_PROMPT_MAX) return invalid(`頼む内容は1〜${SCHEDULE_PROMPT_MAX}文字で入力してください。`);
    data.prompt = prompt;
  }
  if (change.days !== undefined) {
    const days = parseDaysText(change.days);
    if (!days) return invalid("曜日を選んでください。");
    data.daysMask = maskOfDaysText(days);
  }
  if (change.time !== undefined) {
    const time = parseTimeText(change.time);
    if (!time) return invalid("30分刻みの時刻を選んでください。");
    [data.hour, data.minute] = time.split(":").map(Number) as [number, number];
  }
  if (change.enabled !== undefined) {
    if (typeof change.enabled !== "boolean") return invalid("指定が正しくありません。");
    data.enabled = change.enabled;
  }
  const retimed =
    (data.daysMask !== undefined && data.daysMask !== row.daysMask) ||
    (data.hour !== undefined && (data.hour !== row.hour || data.minute !== row.minute)) ||
    (data.enabled === true && !row.enabled);
  if (retimed) data.armedAt = now;
  await db.hermesSchedule.updateMany({ where: { id, userId }, data });
  return { ok: true };
}

export async function deleteSchedule(userId: string, id: string): Promise<boolean> {
  return (await db.hermesSchedule.deleteMany({ where: { id, userId } })).count === 1;
}

/** 会話が定期実行で始まったものなら、その名前と日時（チャットの帯）。設定を消した後は名前がnull。 */
export async function scheduleOfSession(userId: string, sessionId: string): Promise<{ title: string | null; startedAt: string } | null> {
  const session = await db.hermesSession.findFirst({ where: { sessionId, userId }, select: { scheduleId: true, createdAt: true } });
  if (!session?.scheduleId) return null;
  const schedule = await db.hermesSchedule.findFirst({ where: { id: session.scheduleId, userId }, select: { title: true } });
  return { title: schedule?.title ?? null, startedAt: session.createdAt.toISOString() };
}

/** 会話一覧の⏰の印を付けるセッション。 */
export async function scheduledSessionIds(userId: string, sessionIds: string[]): Promise<Set<string>> {
  if (sessionIds.length === 0) return new Set();
  const rows = await db.hermesSession.findMany({ where: { userId, sessionId: { in: sessionIds }, scheduleId: { not: null } }, select: { sessionId: true } });
  return new Set(rows.map((row) => row.sessionId));
}
