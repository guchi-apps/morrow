import { db } from "@/lib/db";
import { getMailCached, type MailUser } from "@/lib/mail/aide-client";
import { callToolJson, connectedServerFor, McpCallError } from "@/lib/mcp/direct-call";
import type { ConnectedServer } from "@/lib/mcp/connections";
import { MISSING_SCOPE_REASON } from "@/lib/mcp/tool-error";

import {
  CANDIDATE_WINDOW,
  parseEventCandidates,
  parseTravelCandidates,
  findScheduleTarget,
  findTaskTarget,
  mergeTaskCandidates,
  nextTaskCursor,
  parseLinkKind,
  parseLinkSource,
  type LinkCandidate,
  type LinkKind,
  type LinkSource,
  type LinkTarget,
  type LinkView,
} from "@/lib/mail/link-core";

/**
 * メールと予定・タスクの紐づけ（#834）。**サーバー専用**（Prismaを引く）。
 * 紐づけは押した操作の控えで、台帳の複製の正ではない。保存・取得の失敗は本筋（メール・予定の表示）を止めない。
 * 持ち主の照合（メールが本人のものか）は呼び出し側が `getMail()` で済ませる。
 */

const SELECT = { id: true, messageId: true, kind: true, targetId: true, calendarId: true, title: true, dateText: true, source: true } as const;

function view(row: { id: string; messageId: string; kind: string; targetId: string; calendarId: string | null; title: string; dateText: string | null; source: string }): LinkView {
  return {
    id: row.id,
    messageId: row.messageId,
    kind: parseLinkKind(row.kind),
    targetId: row.targetId,
    calendarId: row.calendarId,
    title: row.title,
    dateText: row.dateText,
    source: parseLinkSource(row.source),
  };
}

/** メールの `Message-ID`。読めなければnull（紐づけの保存は止めない）。持ち主の照合は `getMailCached()` が行う。 */
async function rfcMessageIdOf(user: MailUser, messageId: string): Promise<string | null> {
  try {
    const mail = await getMailCached(user, messageId);
    return mail.ok ? mail.value.message.rfcMessageId : null;
  } catch {
    return null;
  }
}

/**
 * 紐づけを保存する。すでにあれば何もしない（最初の `source` を残す）。保存できたらtrue。
 * 直後にアーカイブされても引けるように、**保存した時点で `Message-ID` を控える**（#1417）。
 * 呼び出し側が本文を取得済みならその値を `known` で渡す（省くとここで読む）。
 */
export async function addMailLink(
  user: MailUser,
  messageId: string,
  target: LinkTarget,
  source: LinkSource,
  known?: string | null,
): Promise<boolean> {
  const userId = user.id;
  const rfcMessageId = known === undefined ? await rfcMessageIdOf(user, messageId) : known;
  try {
    await db.mailLink.upsert({
      where: { userId_messageId_kind_targetId: { userId, messageId, kind: target.kind, targetId: target.targetId } },
      create: { userId, messageId, kind: target.kind, targetId: target.targetId, calendarId: target.calendarId, title: target.title, dateText: target.dateText, source, rfcMessageId },
      update: rfcMessageId ? { rfcMessageId } : {},
    });
    return true;
  } catch (error) {
    console.error("[aide-bot] メールの紐づけの保存に失敗した", error instanceof Error ? error.message : error);
    return false;
  }
}

/** この対応より前の紐づけの埋め合わせ（#1417）。控えの無い行にだけ `Message-ID` を足す。失敗は黙って捨てる。 */
export async function fillRfcMessageId(userId: string, messageId: string, rfcMessageId: string | null): Promise<void> {
  if (!rfcMessageId) return;
  try {
    await db.mailLink.updateMany({ where: { userId, messageId, rfcMessageId: null }, data: { rfcMessageId } });
  } catch (error) {
    console.error("[aide-bot] メールの紐づけの控えの追記に失敗した", error instanceof Error ? error.name : error);
  }
}

/** Morrowからタスクの日付を変えた回に、紐づけの控えの日付を合わせる（#1584）。失敗は黙って捨てる。 */
export async function updateLinkedTaskDate(userId: string, targetId: string, dateText: string | null): Promise<void> {
  try {
    await db.mailLink.updateMany({ where: { userId, kind: "task", targetId }, data: { dateText } });
  } catch (error) {
    console.error("[aide-bot] メールの紐づけの日付の更新に失敗した", error instanceof Error ? error.name : error);
  }
}

/** 紐づけを外す。自分の行だけ。外せたらtrue。 */
export async function removeMailLink(userId: string, id: string): Promise<boolean> {
  try {
    const result = await db.mailLink.deleteMany({ where: { id, userId } });
    return result.count > 0;
  } catch (error) {
    console.error("[aide-bot] メールの紐づけの解除に失敗した", error instanceof Error ? error.message : error);
    return false;
  }
}

export async function linksForMessage(userId: string, messageId: string): Promise<LinkView[]> {
  try {
    const rows = await db.mailLink.findMany({ where: { userId, messageId }, orderBy: { createdAt: "asc" }, select: SELECT });
    return rows.map(view);
  } catch {
    return [];
  }
}

/**
 * 候補の取得に失敗したときの画面の文。接続の権限（scope）不足は待っても直らないので、
 * 「時間をおいて」ではなく繋ぎ直しを案内する（#922）。
 */
function failureMessage(error: unknown, fallback: string): string {
  if (error instanceof McpCallError && error.reason === MISSING_SCOPE_REASON) return `${MISSING_SCOPE_REASON}。`;
  return fallback;
}

export type CandidateResult = { ok: true; items: LinkCandidate[] } | { ok: false; kind: "unconfigured" | "failed"; message: string };

/** 予定の候補: 今日の前後（-7〜+6日）。 */
export async function eventCandidates(userId: string): Promise<CandidateResult> {
  const server = await connectedServerFor(userId, "aide");
  if (!server) return { ok: false, kind: "unconfigured", message: "AIDEが接続されていません。設定の接続から繋いでください。" };
  try {
    const json = await callToolJson(server, "list_events", { ...CANDIDATE_WINDOW });
    if (json.configured === false || json.complete === false) {
      return { ok: false, kind: "failed", message: "予定を取得できませんでした（一部が読めません）。時間をおいて試してください。" };
    }
    return { ok: true, items: parseEventCandidates(json) };
  } catch (error) {
    console.error("[aide-bot] 紐づけ候補（予定）の取得に失敗した", error instanceof Error ? error.message : error);
    return { ok: false, kind: "failed", message: failureMessage(error, "予定を取得できませんでした。時間をおいて試してください。") };
  }
}

/**
 * AIの分析に渡す予定・移動の候補（#1411）。`date` を省くと既定の期間、渡すとその1日。
 * 取れなかった・一部しか読めない回は null（「無い」と混ぜない）。
 */
export async function scheduleCandidates(userId: string, date?: string): Promise<LinkCandidate[] | null> {
  const server = await connectedServerFor(userId, "aide");
  if (!server) return null;
  try {
    const json = await callToolJson(server, "list_events", date ? { date, days: 1 } : { ...CANDIDATE_WINDOW });
    if (json.configured === false || json.complete === false) return null;
    // 手で選ぶ画面の件数の上限は掛けない（日付順で切ると先の日が落ちる。#1429）。載せる件数はプロンプト側で絞る
    return [...parseTravelCandidates(json, Infinity), ...parseEventCandidates(json, Infinity)];
  } catch (error) {
    console.error("[aide-bot] 紐づけ候補（予定・移動）の取得に失敗した", error instanceof Error ? error.message : error);
    return null;
  }
}

/**
 * `list_tasks` は `dateField` を省くと期限のあるタスクしか返さない（YoteiFlowの既定が `due`。#1211）ので、3通りを取って合わせる。
 * また1ページは絞り込み前の件数なので、続き（`hasMore`）を辿る（上限つき）。
 */
const TASK_DATE_FIELDS = ["due", "planned", "none"] as const;
const TASK_PAGE_MAX = 5;

async function openTaskPages(server: ConnectedServer, dateField: (typeof TASK_DATE_FIELDS)[number]): Promise<unknown[]> {
  const pages: unknown[] = [];
  let cursor: string | null = null;
  do {
    const json: Record<string, unknown> = await callToolJson(server, "list_tasks", { status: "open", dateField, limit: 100, ...(cursor ? { cursor } : {}) });
    // 道具の失敗（`ok: false`）を「0件」と混ぜない
    if (json.ok === false) throw new McpCallError("list_tasks が失敗を返しました");
    pages.push(json);
    cursor = nextTaskCursor(json);
  } while (cursor && pages.length < TASK_PAGE_MAX);
  return pages;
}

/**
 * 未完了のタスクを `dateField` 3通り（期限あり・予定日だけ・どちらも無し）で取り、応答を並べて返す。
 * 同じタスクが複数の応答に出うるので、使う側でidで1件にまとめる。チャットの今日の状態（#1212）も同じ取り方を使う。
 */
export async function fetchOpenTaskResponses(server: ConnectedServer): Promise<unknown[]> {
  const pages = await Promise.all(TASK_DATE_FIELDS.map((dateField) => openTaskPages(server, dateField)));
  return pages.flat();
}

type OpenTaskResult = { ok: true; responses: unknown[] } | Extract<CandidateResult, { ok: false }>;

async function openTaskResponsesFor(userId: string): Promise<OpenTaskResult> {
  const server = await connectedServerFor(userId, "aide");
  if (!server) return { ok: false, kind: "unconfigured", message: "AIDEが接続されていません。設定の接続から繋いでください。" };
  try {
    return { ok: true, responses: await fetchOpenTaskResponses(server) };
  } catch (error) {
    console.error("[aide-bot] 紐づけ候補（タスク）の取得に失敗した", error instanceof Error ? error.message : error);
    return { ok: false, kind: "failed", message: failureMessage(error, "タスクを取得できませんでした。時間をおいて試してください。") };
  }
}

/** タスクの候補: 未完了のもの。 */
export async function taskCandidates(userId: string): Promise<CandidateResult> {
  const open = await openTaskResponsesFor(userId);
  return open.ok ? { ok: true, items: mergeTaskCandidates(open.responses) } : open;
}

/** `not_found` は紐づけ先が消えた・変わった回だけ（分析し直すと直る）。取得の失敗・未接続は分ける。 */
export type LookupResult =
  | { ok: true; target: LinkTarget; time: string | null }
  | { ok: false; kind: "not_found" | "unconfigured" | "failed"; message: string };

const NOT_FOUND = "紐づけ先が見つかりませんでした（削除・変更された可能性があります）。";

/**
 * チャットの提案（#1388）で名指しされた紐づけ先を、AIDEから引き直して確かめる。予定・移動は指定の日の1日ぶん、
 * タスクは未完了の一覧から探す。題名・日付はここで読んだ値を使う（提案の値は使わない）。
 */
export async function lookupLinkTarget(
  userId: string,
  query: { kind: LinkKind; targetId: string; calendarId: string | null; date: string | null },
): Promise<LookupResult> {
  if (query.kind === "task") {
    const open = await openTaskResponsesFor(userId);
    if (!open.ok) return open;
    // 画面の候補（日付順の60件）ではなく、取れた全件から探す
    const hit = findTaskTarget(open.responses, query.targetId);
    if (!hit) return { ok: false, kind: "not_found", message: NOT_FOUND };
    const { time, ...target } = hit;
    return { ok: true, target, time };
  }
  if (!query.date) return { ok: false, kind: "not_found", message: "紐づけ先の日付が分かりませんでした。" };
  const server = await connectedServerFor(userId, "aide");
  if (!server) return { ok: false, kind: "unconfigured", message: "AIDEが接続されていません。設定の接続から繋いでください。" };
  try {
    const json = await callToolJson(server, "list_events", { date: query.date, days: 1 });
    const found = findScheduleTarget(json, { kind: query.kind, targetId: query.targetId, calendarId: query.calendarId, date: query.date });
    if (found.ok) return found;
    // 取れなかった回を「無い」と混ぜない
    if (json.configured === false || json.complete === false) return { ok: false, kind: "failed", message: "予定を取得できませんでした。時間をおいて試してください。" };
    if (found.reason === "no_travel_id") return { ok: false, kind: "failed", message: "移動のidがまだ返らないため紐づけできません（AIDEの更新が必要です）。" };
    if (found.reason === "ambiguous") return { ok: false, kind: "failed", message: "同じ予定が複数のカレンダーにあるため、決められませんでした。カレンダーを指定して頼み直してください。" };
    return { ok: false, kind: "not_found", message: NOT_FOUND };
  } catch (error) {
    console.error("[aide-bot] 紐づけ先の取得に失敗した", error instanceof Error ? error.message : error);
    return { ok: false, kind: "failed", message: failureMessage(error, "予定を取得できませんでした。時間をおいて試してください。") };
  }
}
