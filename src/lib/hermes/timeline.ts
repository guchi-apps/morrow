import { db } from "@/lib/db";
import { isMailMessageId } from "@/lib/mail/contract";

import { hermesClient } from "./client";
import { HermesError } from "./client-core";
import { HISTORY_MAX_LIMIT, type HistoryMessage } from "./contract";
import { mailHeaderFor } from "./mail-context";
import { currentMainSession } from "./main-session";
import { dateTimeLabel } from "./schedule-core";
import {
  collectSessionBlocks,
  mergeEntries,
  quakeNote,
  scheduleNote,
  scheduleRange,
  QUAKE_NOTE_MAX_ITEMS,
  QUAKE_NOTE_WINDOW_MS,
  SCHEDULE_NOTE_MAX_ITEMS,
  TIMELINE_MAX_QUAKES,
  TIMELINE_MAX_SCHEDULES,
  TIMELINE_MAX_SESSIONS,
  TIMELINE_MAX_SUBSESSIONS,
  type TimelineCursor,
  type TimelineEntry,
  type TimelineMail,
  type TimelinePage,
} from "./timeline-core";
import { activeTurnOfSession } from "./turn-pump";

/**
 * 会話1本の履歴（#1614）。**サーバー専用。** 本流のセッション（`lastTurnAt` のあるもの。区切り済みを含む）の履歴を
 * Hermesから引き、定期実行の結果・発言に添えたメール（`ChatTurnMark`）を重ねて返す。Morrowは本文を保存しない。
 */

/** 件名を引くメールの上限（1ページ分）。 */
const MAIL_HEADER_LIMIT = 10;
/** 定期実行の結果を次の発言で伝える期限。 */
const SCHEDULE_NOTE_WINDOW_MS = 48 * 60 * 60 * 1000;

/** 本流の会話。定期実行と分けた会話（`sub`。#1749）は入れない。 */
const MAIN_WHERE = { lastTurnAt: { not: null }, scheduleId: null, kind: { not: "sub" } } as const;

async function readHistory(sessionId: string, before: number | undefined) {
  try {
    return await (await hermesClient()).history(sessionId, { limit: HISTORY_MAX_LIMIT, before });
  } catch (error) {
    if (error instanceof HermesError && error.kind === "no_session") return null;
    throw error;
  }
}

/** 定期実行の結果（その会話の最後の返答）。無ければnull。 */
async function scheduleResultOf(sessionId: string): Promise<string | null> {
  const history = await readHistory(sessionId, undefined);
  return history?.messages.findLast((m) => m.role === "assistant" && m.text.trim() !== "")?.text ?? null;
}

async function scheduleTitles(userId: string, ids: string[]): Promise<Map<string, string>> {
  const rows = await db.hermesSchedule.findMany({ where: { userId, id: { in: ids } }, select: { id: true, title: true } });
  return new Map(rows.map((row) => [row.id, row.title]));
}

async function mainSessionsFrom(userId: string, cursor: TimelineCursor | null) {
  const select = { sessionId: true, createdAt: true } as const;
  let head: { sessionId: string; createdAt: Date }[] = [];
  let olderThan: Date | null = cursor && "before" in cursor ? new Date(cursor.before) : null;
  if (cursor && "session" in cursor) {
    const row = await db.hermesSession.findFirst({ where: { userId, sessionId: cursor.session, ...MAIN_WHERE }, select });
    if (!row) return { sessions: [], hasMore: false };
    head = [row];
    olderThan = row.createdAt;
  }
  const rows = await db.hermesSession.findMany({
    where: { userId, ...MAIN_WHERE, ...(olderThan ? { createdAt: { lt: olderThan } } : {}) },
    orderBy: { createdAt: "desc" },
    take: TIMELINE_MAX_SESSIONS + 1,
    select,
  });
  const all = [...head, ...rows];
  return {
    sessions: all.slice(0, TIMELINE_MAX_SESSIONS).map((row) => ({ sessionId: row.sessionId, createdAt: row.createdAt.getTime() })),
    hasMore: all.length > TIMELINE_MAX_SESSIONS,
  };
}

async function mailMarks(userId: string, sessionIds: string[]) {
  if (sessionIds.length === 0) return [];
  return db.chatTurnMark.findMany({
    where: { userId, sessionId: { in: sessionIds }, mailMessageId: { not: null } },
    select: { sessionId: true, at: true, mailMessageId: true },
  });
}

export async function loadTimeline(user: { id: string; email: string | null }, cursor: TimelineCursor | null): Promise<TimelinePage> {
  const { sessions, hasMore } = await mainSessionsFrom(user.id, cursor);
  const { blocks, next: sessionNext } = await collectSessionBlocks({ sessions, hasMoreSessions: hasMore, cursor, read: readHistory });

  // 定期実行。本流がもう無い回は古い分も出し、上限を超えたら続きを読めるようにする
  const range = scheduleRange(cursor, sessionNext);
  const scheduled = await db.hermesSession.findMany({
    where: {
      userId: user.id,
      scheduleId: { not: null },
      createdAt: { ...(range.lower !== null ? { gte: new Date(range.lower) } : {}), ...(range.upper !== null ? { lt: new Date(range.upper) } : {}) },
    },
    orderBy: { createdAt: "desc" },
    take: TIMELINE_MAX_SCHEDULES + 1,
    select: { sessionId: true, createdAt: true, scheduleId: true },
  });
  const cards = scheduled.slice(0, TIMELINE_MAX_SCHEDULES);
  const scheduleNext: TimelineCursor | null = scheduled.length > TIMELINE_MAX_SCHEDULES ? { before: cards[cards.length - 1].createdAt.getTime() } : null;
  const titles = await scheduleTitles(user.id, cards.map((row) => row.scheduleId as string));
  const scheduleEntries: TimelineEntry[] = await Promise.all(
    cards.map(async (row) => {
      const running = activeTurnOfSession(user.id, row.sessionId) !== null;
      // 1件読めなくても会話は出す（本文の代わりに読めなかったことを示す）
      const text = running ? null : await scheduleResultOf(row.sessionId).catch(() => null);
      return { type: "schedule", sessionId: row.sessionId, at: row.createdAt.getTime(), title: titles.get(row.scheduleId as string) ?? null, text, running };
    }),
  );

  // 地震の通知（#1703）。定期実行と同じ時刻の範囲で、同じ並びに混ぜる。上限を超えたら続きを読めるようにする
  const quakeRows = await db.quakeAlert.findMany({
    where: {
      userId: user.id,
      createdAt: { ...(range.lower !== null ? { gte: new Date(range.lower) } : {}), ...(range.upper !== null ? { lt: new Date(range.upper) } : {}) },
    },
    orderBy: { createdAt: "desc" },
    take: TIMELINE_MAX_QUAKES + 1,
  });
  const quakeCards = quakeRows.slice(0, TIMELINE_MAX_QUAKES);
  const quakeNext: TimelineCursor | null = quakeRows.length > TIMELINE_MAX_QUAKES ? { before: quakeCards[quakeCards.length - 1].createdAt.getTime() } : null;
  const quakeEntries: TimelineEntry[] = quakeCards.map((row) => ({
    type: "quake" as const,
    id: row.id,
    at: row.createdAt.getTime(),
    kind: row.kind === "observed" || row.kind === "none" ? row.kind : "predicted",
    placeLabel: row.placeLabel,
    intensity: row.intensity,
    epicenter: row.epicenter,
    magnitude: row.magnitude,
  }));

  // 分けた会話（#1749）へのリンク。始めた時刻の位置に1行残す
  const subRows = await db.hermesSession.findMany({
    where: {
      userId: user.id,
      kind: "sub",
      createdAt: { ...(range.lower !== null ? { gte: new Date(range.lower) } : {}), ...(range.upper !== null ? { lt: new Date(range.upper) } : {}) },
    },
    orderBy: { createdAt: "desc" },
    take: TIMELINE_MAX_SUBSESSIONS + 1,
    select: { sessionId: true, createdAt: true, title: true },
  });
  const subCards = subRows.slice(0, TIMELINE_MAX_SUBSESSIONS);
  const subNext: TimelineCursor | null = subRows.length > TIMELINE_MAX_SUBSESSIONS ? { before: subCards[subCards.length - 1].createdAt.getTime() } : null;
  const subEntries: TimelineEntry[] = subCards.map((row) => ({ type: "subsession", sessionId: row.sessionId, at: row.createdAt.getTime(), title: row.title ?? "分けた会話" }));

  const marks = await mailMarks(user.id, blocks.map((block) => block.sessionId));
  const mailIds = [...new Set(marks.map((mark) => mark.mailMessageId).filter(isMailMessageId))].slice(-MAIL_HEADER_LIMIT);
  const headers = new Map<string, TimelineMail>(await Promise.all(mailIds.map(async (id) => [id, await mailHeaderFor(user, id)] as const)));
  const mailByMessage = new Map(marks.map((mark) => [`${mark.sessionId}:${mark.at.getTime()}`, mark.mailMessageId as string]));

  const messageEntries: TimelineEntry[] = blocks.flatMap((block) =>
    block.messages.map((message: HistoryMessage) => {
      const mailId = message.role === "user" && message.at !== null ? mailByMessage.get(`${block.sessionId}:${message.at}`) : undefined;
      return {
        type: "message" as const,
        sessionId: block.sessionId,
        role: message.role,
        text: message.text,
        at: message.at,
        ...(message.tools?.length ? { hasToolCalls: true } : {}),
        ...(mailId ? { mail: headers.get(mailId) ?? { id: mailId, subject: null, from: null } } : {}),
      };
    }),
  );

  // カードが上限を超えた回は、より新しい側（読んだ範囲の下端）から続ける
  const oldest = [scheduleNext, quakeNext, subNext].filter((cursor): cursor is { before: number } => cursor !== null && "before" in cursor).sort((a, b) => b.before - a.before)[0] ?? null;
  const next: TimelineCursor | null = sessionNext ?? oldest;
  const current = await currentMainSession(user.id);
  return { entries: mergeEntries(messageEntries, [...scheduleEntries, ...quakeEntries, ...subEntries]), next, currentSessionId: current?.sessionId ?? null };
}

/**
 * まだ秘書へ伝えていない定期実行の結果（直近48時間）。次の本流の発言の先頭へ添える。実行中・読めない回は
 * 伝達済みにせず、次の回でもう一度試す。失敗しても発言は止めない。
 */
export async function pendingScheduleNotes(userId: string, now: Date = new Date()): Promise<{ text: string; ids: string[] }> {
  try {
    const rows = await db.hermesSession.findMany({
      where: { userId, scheduleId: { not: null }, resultReportedAt: null, createdAt: { gt: new Date(now.getTime() - SCHEDULE_NOTE_WINDOW_MS) } },
      orderBy: { createdAt: "desc" },
      take: SCHEDULE_NOTE_MAX_ITEMS,
      select: { sessionId: true, createdAt: true, scheduleId: true },
    });
    if (rows.length === 0) return { text: "", ids: [] };
    const titles = await scheduleTitles(userId, rows.map((row) => row.scheduleId as string));
    const items = await Promise.all(
      rows.reverse().map(async (row) => {
        if (activeTurnOfSession(userId, row.sessionId)) return null;
        const text = await scheduleResultOf(row.sessionId);
        return text ? { id: row.sessionId, title: titles.get(row.scheduleId as string) ?? null, at: dateTimeLabel(row.createdAt), text } : null;
      }),
    );
    const ready = items.filter((item) => item !== null);
    return { text: scheduleNote(ready), ids: ready.map((item) => item.id) };
  } catch (error) {
    console.error("[aide-bot] 定期実行の結果を秘書へ伝える準備に失敗した", error instanceof Error ? error.message : error);
    return { text: "", ids: [] };
  }
}

export async function markScheduleNotesReported(userId: string, sessionIds: string[]): Promise<void> {
  if (sessionIds.length === 0) return;
  await db.hermesSession
    .updateMany({ where: { userId, sessionId: { in: sessionIds } }, data: { resultReportedAt: new Date() } })
    .catch((error) => console.error("[aide-bot] 定期実行の伝達を記録できなかった", error instanceof Error ? error.message : error));
}

/** 地震の通知の伝達（#1703）。まだ秘書へ伝えていない直近24時間の分を、次の本流の発言の先頭へデータの枠で添える */
export async function pendingQuakeNotes(userId: string, now: Date = new Date()): Promise<{ text: string; ids: string[] }> {
  try {
    const rows = await db.quakeAlert.findMany({
      where: { userId, reportedAt: null, createdAt: { gt: new Date(now.getTime() - QUAKE_NOTE_WINDOW_MS) } },
      orderBy: { createdAt: "desc" },
      take: QUAKE_NOTE_MAX_ITEMS,
    });
    if (rows.length === 0) return { text: "", ids: [] };
    return {
      text: quakeNote(
        rows.reverse().map((row) => ({
          kind: row.kind,
          at: dateTimeLabel(row.createdAt),
          placeLabel: row.placeLabel,
          intensity: row.intensity,
          epicenter: row.epicenter,
          magnitude: row.magnitude,
        })),
      ),
      ids: rows.map((row) => row.id),
    };
  } catch (error) {
    console.error("[aide-bot] 地震の通知を秘書へ伝える準備に失敗した", error instanceof Error ? error.message : error);
    return { text: "", ids: [] };
  }
}

export async function markQuakeNotesReported(userId: string, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  await db.quakeAlert
    .updateMany({ where: { userId, id: { in: ids } }, data: { reportedAt: new Date() } })
    .catch((error) => console.error("[aide-bot] 地震の通知の伝達を記録できなかった", error instanceof Error ? error.message : error));
}
