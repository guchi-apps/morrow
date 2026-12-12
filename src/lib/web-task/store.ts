import { Prisma, type WebTask } from "@prisma/client";

import { db } from "@/lib/db";
import { hermesClient } from "@/lib/hermes/client";
import { HermesError } from "@/lib/hermes/client-core";
import { hermesUsageToApiUsage } from "@/lib/hermes/usage";
import { getMail, type MailUser } from "@/lib/mail/aide-client";
import { mailLinkCandidates } from "@/lib/mail/body-links";
import { isMailMessageId } from "@/lib/mail/contract";
import { isPushKindEnabled } from "@/lib/push/kinds-server";
import { sendPushToUser } from "@/lib/push/subscriptions";
import { recordApiUsage } from "@/lib/usage";
import {
  confirmedBody,
  isFailureCode,
  LINK_CHOICES_MAX,
  messageLinks,
  openableUrl,
  planWebTask,
  WEB_TASK_FAILURES,
  webNote,
  type BridgeWebTaskBody,
  type BridgeWebTaskResult,
  type LinkChoice,
  type WebNoteItem,
  type WebTaskFailureCode,
  type WebTaskKind,
  type WebTaskRequest,
  type WebTaskStatus,
  type WebTaskView,
} from "@/lib/web-task/core";

/**
 * ウェブを読む作業役への依頼（#1574。`docs/hermes-worker.md`）。**サーバー専用。**
 *
 * - **利用者が指示したリンクは、確認カードを押すまで開かない**（`pending`。開くのは `confirmWebTask()` だけ）
 * - **URLは秘書に書かせない。** 利用者の発言か、今のメール本文からコードが取り出す。秘書がURLを書けるのは検索で見つけたページだけで、
 *   同じターンの `web_search` の結果に出たURLと一致しなければ開かない（#1608）
 * - 答えの本文はDBに持たない（作業役のセッションから都度読む）。URL全体・依頼の文は確認待ちと実行中だけ
 */

const PENDING_TTL_MS = 24 * 60 * 60 * 1000;
/** ブリッジの待ち時間（150秒）を大きく超えた実行中は、再起動などで失われた回。 */
const STALE_RUNNING_MS = 5 * 60 * 1000;
const LIST_WINDOW_MS = 24 * 60 * 60 * 1000;
const RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
/** この間にカードが状態を取りに来ていれば、画面を見ているとみなす。 */
const WATCHING_MS = 10_000;

type StoredArgs = { choices?: LinkChoice[]; url?: string; instruction: string; redirected?: boolean };

const globalForSeen = globalThis as unknown as { morrowWebTaskSeen?: Map<string, number> };
const lastSeen = (globalForSeen.morrowWebTaskSeen ??= new Map<string, number>());

function argsOf(row: WebTask): StoredArgs {
  const value = row.args as Partial<StoredArgs> | null;
  return {
    instruction: typeof value?.instruction === "string" ? value.instruction : "",
    url: typeof value?.url === "string" ? value.url : undefined,
    redirected: value?.redirected === true,
    choices: Array.isArray(value?.choices)
      ? value.choices.filter((c): c is LinkChoice => typeof c?.url === "string" && typeof c?.host === "string" && typeof c?.label === "string")
      : [],
  };
}

function kindOf(row: WebTask): WebTaskKind {
  return row.kind === "source" || row.kind === "search" ? row.kind : "link";
}

const TITLES: Record<WebTaskKind, string> = { source: "公式ページ", link: "指示されたリンク", search: "検索で見つけたページ" };

function titleOf(row: WebTask): string {
  return TITLES[kindOf(row)];
}

/** 答えを読み直せないまま取得からこの時間が過ぎたら、諦めて秘書へそう伝える。 */
const ANSWER_GIVE_UP_MS = 24 * 60 * 60 * 1000;

/** 期限切れの確認待ちと中断した実行のURL・依頼の文を消す。`userId` が無ければ全利用者。 */
async function sweep(userId?: string, now = new Date()): Promise<void> {
  await db.webTask.updateMany({
    where: { userId, status: "pending", expiresAt: { lt: now } },
    data: { status: "expired", args: Prisma.DbNull },
  });
  await db.webTask.updateMany({
    where: { userId, status: "running", updatedAt: { lt: new Date(now.getTime() - STALE_RUNNING_MS) } },
    data: { status: "failed", errorCode: "interrupted", args: Prisma.DbNull },
  });
}

async function isBusy(userId: string): Promise<boolean> {
  await sweep(userId);
  return (await db.webTask.count({ where: { userId, status: "running" } })) > 0;
}

function codeOf(error: unknown): WebTaskFailureCode {
  if (!(error instanceof HermesError)) return "bridge";
  if (error.kind === "feature_disabled" || error.kind === "not_configured" || error.kind === "bridge_outdated") return "not_configured";
  if (error.kind === "bridge_busy") return "busy";
  return "bridge";
}

/** `recheck` は転送先が別のサイトで、もう一度の確認を待つ回。 */
async function notify(row: WebTask, recheck: boolean): Promise<void> {
  if (Date.now() - (lastSeen.get(row.id) ?? 0) < WATCHING_MS) return;
  try {
    if (!(await isPushKindEnabled(row.userId, "hermes-reply"))) return;
    await sendPushToUser(
      row.userId,
      // 本文に結果は載せない（配信サービスを通るため）
      {
        ...(recheck
          ? { title: "ウェブの読み取りに確認が必要です", body: "別のサイトへ転送されました。チャットを開いて、URLを確かめてください。" }
          : { title: "ウェブの読み取りが終わりました", body: "チャットを開いて、結果を確かめてください。" }),
        url: `/chat?session=${encodeURIComponent(row.sessionId)}`, tag: "hermes-reply",
      },
      { kind: "hermes-reply" },
    );
  } catch (error) {
    console.error("[aide-bot] ウェブの読み取りの通知を送れなかった", error instanceof Error ? error.message : error);
  }
}

/** ブリッジで読み、結果を記録する。呼び出し側は待たない。 */
async function execute(row: WebTask, body: BridgeWebTaskBody): Promise<void> {
  let result: BridgeWebTaskResult;
  try {
    result = await (await hermesClient()).runWebTask(body);
  } catch (error) {
    console.error("[aide-bot] ウェブの読み取りに失敗した", error instanceof HermesError ? error.kind : error instanceof Error ? error.name : "unknown");
    result = { status: "failed", error: codeOf(error) };
  }

  const usage = result.status !== "redirect" ? hermesUsageToApiUsage(result.usage) : null;
  if (usage) await recordApiUsage({ userId: row.userId, feature: "hermes_web_task", model: usage.model, usage: usage.usage });

  let data: Prisma.WebTaskUpdateManyMutationInput;
  if (result.status === "redirect") {
    // 利用者が指示したリンクだけ、行き先を出してもう一度確認する。一覧のページは許可ホストの外へは行かない
    const next = kindOf(row) !== "source" ? openableUrl(result.redirectUrl) : null;
    data = next
      ? {
          status: "pending",
          args: { choices: [{ url: next.href, host: next.host, label: "転送先" }], instruction: "instruction" in body ? body.instruction : "", redirected: true },
          expiresAt: new Date(Date.now() + PENDING_TTL_MS),
        }
      : { status: "failed", errorCode: "blocked", args: Prisma.DbNull };
  } else if (result.status === "failed") {
    data = { status: "failed", errorCode: result.error, args: Prisma.DbNull };
  } else {
    const url = openableUrl(result.url);
    data = {
      status: result.status,
      host: url?.host.slice(0, 253) ?? null,
      // リンクはURLを残さない（使い切りの鍵が入りうる）
      url: kindOf(row) === "source" && url ? url.href.slice(0, 1000) : null,
      workerSessionId: result.workerSessionId.slice(0, 128),
      fetchedAt: new Date(result.fetchedAt),
      args: Prisma.DbNull,
    };
  }
  const updated = await db.webTask.updateMany({ where: { id: row.id, status: "running" }, data });
  if (updated.count === 1) await notify(row, data.status === "pending");
}

function start(row: WebTask, body: BridgeWebTaskBody): void {
  lastSeen.set(row.id, Date.now());
  void execute(row, body).catch((error) => console.error("[aide-bot] ウェブの読み取りの記録に失敗した", error instanceof Error ? error.message : error));
}

/** メール本文の開けるリンク。持ち主の照合は `getMail()`。 */
async function mailChoices(user: MailUser, messageId: string): Promise<LinkChoice[] | null> {
  if (!isMailMessageId(messageId)) return null;
  const result = await getMail(user, messageId);
  if (!result.ok) return null;
  const { html, text } = result.value.message;
  return mailLinkCandidates(html ?? null, text ?? null)
    .flatMap((link) => {
      const url = openableUrl(link.url);
      return url ? [{ url: url.href, host: url.host, label: link.text }] : [];
    })
    .slice(0, LINK_CHOICES_MAX);
}

/** 秘書の依頼を受ける。一覧のページはすぐ読み始め、リンクは確認待ちにする。同じ呼び出しは1回だけ。 */
export async function ingestWebTask(input: {
  user: MailUser;
  sessionId: string;
  callId: string;
  request: WebTaskRequest;
  /** このターンで利用者が打った文。 */
  userText: string;
  /** 同じターンの `web_search` の結果に出たURL（#1608）。 */
  searchLinks?: readonly LinkChoice[];
}): Promise<string | null> {
  const { user, request } = input;
  if (!input.sessionId) return null;
  const base = {
    userId: user.id,
    sessionId: input.sessionId.slice(0, 128),
    callId: input.callId.slice(0, 128),
    expiresAt: new Date(Date.now() + PENDING_TTL_MS),
  };
  const links =
    request.kind === "message" ? messageLinks(input.userText) : request.kind === "mail" ? await mailChoices(user, request.messageId) : [];
  const busy = request.kind === "source" && (await isBusy(user.id));
  const plan = planWebTask(request, { links, busy, userText: input.userText, searchLinks: input.searchLinks });
  if (!plan) return null;
  let row: WebTask;
  try {
    row = await db.webTask.create({
      data: {
        ...base,
        kind: plan.kind,
        sourceId: plan.sourceId,
        status: plan.status,
        errorCode: plan.errorCode,
        ...(plan.choices ? { args: { choices: plan.choices, instruction: plan.instruction ?? "" } } : {}),
      },
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return null;
    throw error;
  }
  if (plan.start) start(row, plan.start);
  return row.id;
}

export type WebTaskAction = { ok: true; view: WebTaskView } | { ok: false; status: number; message: string };

/** 確認カードを押した。**ここを通らない限りリンクは開かない。** 開くのはカードに出したURLのどれかだけ。 */
export async function confirmWebTask(userId: string, id: string, url: string): Promise<WebTaskAction> {
  await sweep(userId);
  const row = await db.webTask.findFirst({ where: { id, userId } });
  if (!row) return { ok: false, status: 404, message: "依頼が見つかりません。" };
  if (row.status !== "pending" || kindOf(row) === "source") return { ok: false, status: 409, message: "この依頼は処理済みです。" };
  const args = argsOf(row);
  const body = confirmedBody({ choices: args.choices ?? [], instruction: args.instruction }, url);
  const choice = args.choices?.find((c) => c.url === url);
  if (!body || !choice) return { ok: false, status: 400, message: "カードに出ているURLを選んでください。" };
  if (await isBusy(userId)) return { ok: false, status: 409, message: WEB_TASK_FAILURES.busy };

  const moved = await db.webTask.updateMany({
    where: { id, userId, status: "pending" },
    data: { status: "running", host: choice.host.slice(0, 253), args: body },
  });
  if (moved.count !== 1) return { ok: false, status: 409, message: "この依頼は処理済みです。" };
  start(row, body);
  return { ok: true, view: (await getWebTask(userId, id))! };
}

export async function cancelWebTask(userId: string, id: string): Promise<WebTaskAction> {
  const moved = await db.webTask.updateMany({ where: { id, userId, status: "pending" }, data: { status: "cancelled", args: Prisma.DbNull } });
  if (moved.count !== 1) return { ok: false, status: 409, message: "この依頼は処理済みです。" };
  return { ok: true, view: (await getWebTask(userId, id))! };
}

/** 作業役の答えを読み直す。読めなければ null。`gone` は作業役の会話が無く、何度読んでも読めない回。 */
async function answerOf(row: WebTask): Promise<{ answer: string | null; gone: boolean }> {
  if ((row.status !== "done" && row.status !== "unconfirmed") || !row.workerSessionId) return { answer: null, gone: false };
  try {
    return { answer: (await (await hermesClient()).webTaskAnswer(row.workerSessionId, AbortSignal.timeout(8_000))).answer, gone: false };
  } catch (error) {
    return { answer: null, gone: error instanceof HermesError && error.kind === "no_session" };
  }
}

async function viewOf(row: WebTask, read?: { answer: string | null }): Promise<WebTaskView> {
  const args = argsOf(row);
  return {
    id: row.id,
    kind: kindOf(row),
    status: row.status as WebTaskStatus,
    title: titleOf(row),
    url: row.url ?? (row.status === "running" ? (args.url ?? null) : null),
    host: row.host,
    choices: row.status === "pending" ? (args.choices ?? []) : [],
    redirected: row.status === "pending" && args.redirected === true,
    answer: (read ?? (await answerOf(row))).answer,
    fetchedAt: row.fetchedAt?.toISOString() ?? null,
    error: row.errorCode && isFailureCode(row.errorCode) ? WEB_TASK_FAILURES[row.errorCode] : null,
  };
}

export async function getWebTask(userId: string, id: string): Promise<WebTaskView | null> {
  await sweep(userId);
  const row = await db.webTask.findFirst({ where: { id, userId } });
  if (!row) return null;
  lastSeen.set(row.id, Date.now());
  return viewOf(row);
}

/** その会話の直近24時間の依頼（古い順）。画面の復元に使う。`createdAt` はカードを戻す位置を決める。 */
export async function listWebTasks(userId: string, sessionId: string): Promise<{ id: string; createdAt: number }[]> {
  const rows = await db.webTask.findMany({
    where: { userId, sessionId: sessionId.slice(0, 128), createdAt: { gt: new Date(Date.now() - LIST_WINDOW_MS) } },
    orderBy: { createdAt: "asc" },
    take: 20,
    select: { id: true, createdAt: true },
  });
  return rows.map((row) => ({ id: row.id, createdAt: row.createdAt.getTime() }));
}

/**
 * 次の発言の先頭で秘書へ伝える結果。答えを読み直せなかった回は伝達済みにせず、次の回でもう一度試す。
 * 作業役の会話が消えた回と、取得から24時間読めない回は、読めなかったことを伝えて終える。
 * 失敗しても発言は止めない。
 */
export async function pendingWebNotes(userId: string, sessionIds: string | string[]): Promise<{ text: string; ids: string[] }> {
  try {
    const rows = await db.webTask.findMany({
      where: { userId, sessionId: { in: (Array.isArray(sessionIds) ? sessionIds : [sessionIds]).map((id) => id.slice(0, 128)) }, reportedAt: null, status: { in: ["done", "unconfirmed", "failed", "cancelled"] } },
      orderBy: { createdAt: "asc" },
      take: 5,
    });
    // 並べて読む（直列だと1件ごとの待ちが積み上がって発言が遅れる）
    const views = await Promise.all(
      rows.map(async (row) => {
        const read = await answerOf(row);
        const view = await viewOf(row, read);
        if ((view.status !== "done" && view.status !== "unconfirmed") || view.answer !== null) return view;
        const since = (row.fetchedAt ?? row.createdAt).getTime();
        if (!read.gone && Date.now() - since < ANSWER_GIVE_UP_MS) return null;
        return { ...view, status: "failed" as const, error: "読み取った答えを読み直せませんでした。" };
      }),
    );
    const items: (WebNoteItem & { id: string })[] = views.filter((view) => view !== null);
    return { text: webNote(items), ids: items.map((item) => item.id) };
  } catch (error) {
    console.error("[aide-bot] ウェブの読み取りの結果を添えられなかった", error instanceof Error ? error.message : error);
    return { text: "", ids: [] };
  }
}

export async function markWebNotesReported(userId: string, ids: string[], now = new Date()): Promise<void> {
  if (ids.length === 0) return;
  await db.webTask.updateMany({ where: { userId, id: { in: ids }, reportedAt: null }, data: { reportedAt: now } });
}

/** 期限切れ・中断の掃除と、30日より古い記録の削除（`/api/mail/cron`）。 */
export async function pruneWebTasks(now = new Date()): Promise<void> {
  // 画面を開かない利用者の期限切れURLもここで消す
  await sweep(undefined, now);
  await db.webTask.deleteMany({ where: { createdAt: { lt: new Date(now.getTime() - RETENTION_MS) } } });
}
