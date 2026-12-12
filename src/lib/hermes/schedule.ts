import type { HermesSchedule } from "@prisma/client";

import { isAllowedUserId } from "@/lib/allowed-user-ids";
import { db } from "@/lib/db";
import { hermesClient } from "@/lib/hermes/client";
import { HermesError } from "@/lib/hermes/client-core";
import { SESSION_ID_PATTERN } from "@/lib/hermes/contract";
import { describeHermesError } from "@/lib/hermes/errors";
import { isHermesProfileOwner } from "@/lib/hermes/profile-owner";
import { buildPrompt } from "@/lib/hermes/prompt-attachment";
import { isScheduleDue, runKey, runStateOf, unattendedNote } from "@/lib/hermes/schedule-core";
import { claimHermesSession } from "@/lib/hermes/session-owner";
import { sessionTitleFrom } from "@/lib/hermes/session-title";
import type { RelayEvent } from "@/lib/hermes/stream-view";
import { registerTurn } from "@/lib/hermes/turn-owners";
import { registerTurnLog, TurnActivity, TurnLog } from "@/lib/hermes/turn-pump";
import { pumpTurn, type UnattendedResult } from "@/lib/hermes/turn-runner";
import { toolLabel } from "@/lib/hermes/tool-labels";
import { isPushKindEnabled } from "@/lib/push/kinds-server";
import { sendPushToUser } from "@/lib/push/subscriptions";

/**
 * 定期実行の実行（#1363）。**サーバー専用。** 起点はcron（`/api/briefing` の `after()`。15分ごと）と、画面の「今すぐ実行」。
 *
 * - 通常のチャットと同じ経路で**新しい会話**を始める（結果はHermesのセッションに残り、そのまま続けて話せる）
 * - **実行直前に、アクセスの許可とHermes profileの持ち主を確かめ直す**（cronにはログインの確認が無い）
 * - **始める前に実行の記録を取る**（最長30分のターンが次のcronと重なっても二重に動かさない）。
 *   ブリッジが混んでいて始められなかった回だけ記録を戻し、次のcronで拾う
 * - 道具の制限は `turn-runner.ts` の無人の回。返答の本文はMorrowのDB・通知に残さない
 */

export type StartResult =
  | { status: "started"; sessionId: string }
  | { status: "skipped" | "busy" | "failed"; message: string };

/** 時間になった定期実行を順に始める。始まるまでだけ待ち、返答は待たない。 */
export async function runDueSchedules(now = new Date()): Promise<{ id: string; result: StartResult }[]> {
  const rows = await db.hermesSchedule.findMany({ where: { enabled: true }, orderBy: [{ hour: "asc" }, { minute: "asc" }, { createdAt: "asc" }] });
  const outcomes: { id: string; result: StartResult }[] = [];
  for (const row of rows) {
    if (!isScheduleDue(row, now) || row.lastRunKey === runKey(row, now)) continue;
    try {
      outcomes.push({ id: row.id, result: await runSchedule(row, { now, key: runKey(row, now) }) });
    } catch (error) {
      console.error(`[aide-bot] 定期実行に失敗した: ${row.id}`, error instanceof Error ? error.message : error);
    }
  }
  return outcomes;
}

/** 「今すぐ実行」。持ち主の予定だけ。定時の分の記録（`lastRunKey`）は変えない。 */
export async function runScheduleNow(userId: string, id: string, now = new Date()): Promise<StartResult> {
  const row = await db.hermesSchedule.findFirst({ where: { id, userId } });
  if (!row) return { status: "failed", message: "定期実行が見つかりません。" };
  return runSchedule(row, { now, key: null });
}

async function runSchedule(row: HermesSchedule, options: { now: Date; key: string | null }): Promise<StartResult> {
  const { now, key } = options;
  const user = await db.user.findUnique({ where: { id: row.userId }, select: { id: true, email: true } });
  if (!user || !isHermesProfileOwner(user) || !(await isAllowedUserId(user.id))) {
    return { status: "skipped", message: "実行を許可されていない利用者の定期実行です。" };
  }
  if (runStateOf(row, now).status === "running") return { status: "skipped", message: "前の実行がまだ終わっていません。" };

  // 読んだ時点から他の起動が進めていなければ、自分が実行する
  const claimed = await db.hermesSchedule.updateMany({
    where: { id: row.id, lastRunAt: row.lastRunAt, lastRunKey: row.lastRunKey },
    data: { lastRunAt: now, lastStatus: "running", lastError: null, ...(key ? { lastRunKey: key } : {}) },
  });
  if (claimed.count !== 1) return { status: "skipped", message: "すでに実行を始めています。" };

  const log = new TurnLog<RelayEvent>();
  const activity = new TurnActivity();
  let turnId: string;
  let sessionId: string;
  let events;
  try {
    events = await (await hermesClient()).startTurn({
      title: sessionTitleFrom(row.title),
      text: buildPrompt([unattendedNote(row.title, now)], row.prompt),
    });
    const first = await events.next();
    if (first.done || first.value.type !== "turn") throw new HermesError("bad_response", "ターンの開始が届かなかった");
    ({ turnId, sessionId } = first.value.data);
    if (!(await claimHermesSession(user.id, sessionId))) throw new HermesError("bad_response", "別の利用者のセッションが返った");
    await db.hermesSession.update({ where: { sessionId: sessionId.slice(0, 128) }, data: { scheduleId: row.id, kind: "schedule" } });
    registerTurn(turnId, user.id);
    registerTurnLog(turnId, user.id, log as TurnLog<unknown>, { sessionId, activity, userText: row.prompt });
    log.push(first.value);
  } catch (error) {
    const kind = error instanceof HermesError ? error.kind : "unreachable";
    void events?.return(undefined).catch(() => {});
    if (kind === "bridge_busy") {
      // 混んでいるだけ。記録を戻して次の起動で拾う
      await db.hermesSchedule.updateMany({
        where: { id: row.id },
        data: { lastRunAt: row.lastRunAt, lastRunKey: row.lastRunKey, lastStatus: row.lastStatus, lastError: row.lastError },
      });
      return { status: "busy", message: describeHermesError(kind).message };
    }
    console.error(`[aide-bot] 定期実行を始められなかった（${kind}）`, error instanceof Error ? error.message : error);
    const message = describeHermesError(kind).message;
    await finish(row, { sessionId: null, error: message });
    return { status: "failed", message };
  }

  await db.hermesSchedule.updateMany({ where: { id: row.id }, data: { lastSessionId: sessionId.slice(0, 128) } });
  void pumpTurn({
    events,
    log,
    userId: user.id,
    userEmail: user.email,
    profileOwner: true,
    turnId,
    sessionId,
    mailId: null,
    activity,
    unattended: { onEnd: (result) => finish(row, { sessionId, error: failureText(result) }) },
  });
  return { status: "started", sessionId };
}

function failureText(result: UnattendedResult): string | null {
  if (result.blockedTool) return `読み取り以外の操作（${toolLabel(result.blockedTool)}）を使おうとしたため中断しました。反映されたかを確かめてください。`;
  if (result.ending === "complete") return null;
  return result.ending === "interrupted" ? "途中で止められました。" : "Hermesの実行が途中で止まりました。";
}

/** 結果を記録して知らせる。通知には返答の中身を載せない（配信サービスを通るため）。 */
async function finish(row: HermesSchedule, result: { sessionId: string | null; error: string | null }): Promise<void> {
  await db.hermesSchedule.updateMany({
    where: { id: row.id },
    data: { lastStatus: result.error ? "failed" : "done", lastError: result.error?.slice(0, 160) ?? null, lastSessionId: result.sessionId?.slice(0, 128) ?? null },
  });
  try {
    if (!(await isPushKindEnabled(row.userId, "hermes-schedule"))) return;
    await sendPushToUser(row.userId, {
      title: result.error ? "定期実行が失敗しました" : "定期実行の結果が届きました",
      body: `「${row.title}」${result.error ? "を最後まで実行できませんでした。" : "の結果を確かめてください。"}`,
      url: result.sessionId && SESSION_ID_PATTERN.test(result.sessionId) ? `/chat?session=${encodeURIComponent(result.sessionId)}` : "/schedules",
      tag: `hermes-schedule:${row.id}`,
    }, { kind: "hermes-schedule" });
  } catch (error) {
    console.error("[aide-bot] 定期実行の通知を送れなかった", error instanceof Error ? error.message : error);
  }
}
