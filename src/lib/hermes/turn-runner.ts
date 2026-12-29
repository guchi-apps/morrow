import { parseActivityCardEvent } from "@/lib/activity/core";
import { parseAlarmCardEvent } from "@/lib/alarm/core";
import { parseTimerCardEvent } from "@/lib/timer/core";
import { parseStopwatchCardEvent } from "@/lib/stopwatch/core";
import { parseSubsessionCardEvent } from "@/lib/subsession/core";
import { parsePlacesCardEvent } from "@/lib/places/core";
import { autoRegisterAfterTurn } from "@/lib/hermes/auto-approve";
import { hermesClient } from "@/lib/hermes/client";
import { SESSION_ID_PATTERN, type BridgeEvent } from "@/lib/hermes/contract";
import { createdLinkTarget } from "@/lib/hermes/mail-context-core";
import { linkCreatedToMail } from "@/lib/hermes/mail-context";
import { parseProposalEvent } from "@/lib/hermes/proposal-core";
import { ingestStreamToolStart, recordAutoAction, withMails } from "@/lib/hermes/proposals";
import { recordHermesTurnUsage } from "@/lib/hermes/record-usage";
import { blockedToolOf } from "@/lib/hermes/schedule-core";
import { summarizeSessionTitleSoon } from "@/lib/hermes/session-summary";
import type { RelayEvent } from "@/lib/hermes/stream-view";
import { isAutoWriteTool, isProposeTool, knownToolKey, resultFailed } from "@/lib/hermes/tool-labels";
import { releaseTurn } from "@/lib/hermes/turn-owners";
import { recordTurnMark } from "@/lib/hermes/turn-mark";
import { expireTurnLog, TurnActivity, TurnLog } from "@/lib/hermes/turn-pump";
import { isPushKindEnabled } from "@/lib/push/kinds-server";
import { sendPushToUser } from "@/lib/push/subscriptions";
import {
  createWebTaskGate,
  parseWebTaskCall,
  takeByToolId,
  SEARCH_LINKS_MAX,
  searchResultLinks,
  WEB_SEARCH_TOOL,
  type LinkChoice,
  type WebTaskReceipt,
} from "@/lib/web-task/core";
import { ingestWebTask } from "@/lib/web-task/store";

/**
 * Hermesのターンの中継（#794。#1363でチャットのRoute Handlerから切り出し、定期実行と共用する）。**サーバー専用。**
 * ブリッジのイベントを読み、提案の保存・使用量・通知を済ませて、ブラウザ向けのイベントを溜めへ積む。
 *
 * **無人の回（`unattended`。定期実行）は扱いを変える**: 提案は保存しない・質問はスキップ・承認は拒否・
 * 読み取り以外の道具が始まったら中断・返答と確認待ちの通知は出さない（呼び出し側が結果を知らせる）。
 */

/** 無人の回の終わり方。`blockedTool` は中断の原因になった道具。 */
export type UnattendedResult = { ending: "complete" | "interrupted" | "error" | null; blockedTool: string | null };

export type UnattendedHooks = { onEnd(result: UnattendedResult): Promise<void> };

/** 画面に出さない動きを溜めへ知らせる間隔（#1358。30分でも180件程度に収める）。 */
const ACTIVITY_EVENT_INTERVAL_MS = 10_000;

/** ブリッジのストリームを最後まで読み切る。ブラウザの接続とは無関係に進む（#1000）。 */
export async function pumpTurn(options: {
  events: AsyncGenerator<BridgeEvent>;
  log: TurnLog<RelayEvent>;
  userId: string;
  /** アーカイブの提案（#1320）の件名を引くときの持ち主の照合に使う。 */
  userEmail: string | null;
  /** 共有profileの持ち主か（記憶・スキルの確認待ち通知は持ち主だけへ送る。#1181。ターンの開始は持ち主に限るが、通知側でも守る）。 */
  profileOwner: boolean;
  /** 最初の `turn` イベントは呼び出し側で処理済み（#1005）。無ければnull。 */
  turnId: string | null;
  sessionId: string;
  /** 会話が結ばれたメール（#1284）・直前に添えたメール（#1614）。作った予定・タスクをここへ紐づける。無ければnull。 */
  mailId: string | null;
  /** 提案の補完（家計簿の元メールidなど）に使うメール。省略時は `mailId`。 */
  proposalMailId?: string | null;
  /** 本流の発言か（#1614・#1626）。ターンの後に、添えたメールとテーマを発言へ結ぶ。 */
  markMain?: boolean;
  /** 本流でこの発言に添えたメール（#1614）。 */
  markMailId?: string | null;
  /** 分けた会話（#1749）のターン。分けるかのカードは出さず、通知はその会話を開く。 */
  subsession?: boolean;
  /** 実行中の表示の時刻（#1358）。 */
  activity: TurnActivity;
  /** このターンで利用者が打った文（#1574。リンクの依頼はここからURLを取り出す）。 */
  userText?: string;
  /** この発言を送った時刻（#1846。送った端末の時計）。タイマー・ストップウォッチのカードへ写す。 */
  spokenAt?: number | null;
  /** 定期実行（#1363）。指定すると無人の回の制限が掛かる。 */
  unattended?: UnattendedHooks;
}): Promise<void> {
  const { events, log, userId, turnId, profileOwner, activity } = options;
  const unattendedRun = options.unattended;
  const proposalMailId = options.proposalMailId === undefined ? options.mailId : options.proposalMailId;
  const spoken = options.spokenAt ? { spokenAt: options.spokenAt } : {};
  let blockedTool: string | null = null;
  let lastActivityEvent = 0;
  const user = { id: userId };
  const currentSessionId = options.sessionId;
  let toolCount = 0;
  let proposalsCreated = 0;
  /** ウェブの読み取りの依頼（#1574）。道具の結果を見てから受ける。 */
  const webGate = createWebTaskGate();
  /** このターンの `web_search` の結果に出たURL（#1608）。秘書が書いたURLは、ここにあるものだけ確認カードに出す。 */
  const searchLinks: LinkChoice[] = [];
  const receiveWebTask = async (receipt: WebTaskReceipt | null) => {
    if (!receipt) return;
    let dropped = "dropped" in receipt ? receipt.dropped : null;
    if ("request" in receipt) {
      try {
        const taskId = await ingestWebTask({
          user: { id: user.id, email: options.userEmail },
          sessionId: currentSessionId,
          callId: `${turnId ?? "turn"}:${receipt.seq}`,
          request: receipt.request,
          userText: options.userText ?? "",
          searchLinks,
        });
        if (taskId) log.push({ type: "web_task", data: { taskId } });
        else dropped = "依頼を記録できませんでした";
      } catch (error) {
        console.error("[aide-bot] ウェブの読み取りの依頼を受けられなかった", error instanceof Error ? error.message : error);
        dropped = "依頼を記録できませんでした";
      }
    }
    // 秘書の返答より後にしか分からないので、カードを出せない回は画面へ知らせる
    if (dropped) log.push({ type: "notice", data: { text: `ウェブの読み取りの依頼を1件受け付けませんでした（${dropped}）。` } });
  };
  // 作成の道具の引数（`tool.complete` には載らないので、`tool.start` で控えて `toolId` で対応させる。#1284・#1618）
  const createCalls: { args: unknown; toolId?: string }[] = [];
  /** ターンの終わり方（#1150の通知の文面）。 */
  let ending: "complete" | "interrupted" | "error" | null = null;

  try {
    for await (const event of events) {
      const now = Date.now();
      // 提案の道具は画面でチップにしない（確認カードになる）ので、実行中の道具として数えない
      if (event.type === "tool.start" && !isProposeTool(event.data.name)) activity.toolStarted(event.data.name, now);
      else if (event.type === "tool.complete" && !isProposeTool(event.data.name)) activity.toolCompleted(now);
      else activity.touch(now);
      if (event.type === "tool.start") {
        toolCount += 1;
        if (options.mailId && isCreateTool(event.data.name)) createCalls.push({ args: event.data.args, toolId: event.data.toolId });
        if (unattendedRun) {
          const blocked = blockedToolOf(event.data.name, event.data.args);
          if (blocked && !blockedTool && turnId) {
            // 呼び出しは始まっているので取り消せるとは限らない。続きを止め、道具名を結果に残す
            blockedTool = blocked;
            await stopTurn(turnId);
          }
          if (isProposeTool(event.data.name)) continue;
        }
        if (isProposeTool(event.data.name)) {
          // 活動記録カード（#1466）は提案ではない。保存・通知・確認待ちの件数に入れず、画面へ呼び出しだけを渡す
          const card = parseActivityCardEvent(event.data.name, event.data.args);
          if (card) {
            webGate.started(event.data.args, toolCount, event.data.toolId);
            log.push({ type: "activity_card", data: card });
            continue;
          }
          // アラームカード（#1646）も提案ではない。予約は利用者が押したときに端末（iOSアプリの殻）が行う
          const alarm = parseAlarmCardEvent(event.data.name, event.data.args);
          if (alarm) {
            webGate.started(event.data.args, toolCount, event.data.toolId);
            // 長さ指定だけ、予約した印の鍵を付ける（#1755。タイマーカードと同じ）
            log.push({ type: "alarm_card", data: alarm.seconds === undefined ? alarm : { ...alarm, cardId: crypto.randomUUID() } });
            continue;
          }
          // タイマーカード（#1674）も同じ。開始は利用者が押したときに端末（iOSアプリの殻）が行う
          const timer = parseTimerCardEvent(event.data.name, event.data.args);
          if (timer) {
            webGate.started(event.data.args, toolCount, event.data.toolId);
            // 受け直しても同じidになる（溜めたイベントをそのまま流す）。開始済みの印の鍵（#1681）
            log.push({ type: "timer_card", data: { ...timer, cardId: crypto.randomUUID(), ...spoken } });
            continue;
          }
          const stopwatch = parseStopwatchCardEvent(event.data.name, event.data.args);
          if (stopwatch) {
            webGate.started(event.data.args, toolCount, event.data.toolId);
            log.push({ type: "stopwatch_card", data: { ...stopwatch, cardId: crypto.randomUUID(), ...spoken } });
            continue;
          }
          // 近くのお店のカード（#1739）も提案ではない。現在地はカードが端末で取り、秘書へは渡さない
          const places = parsePlacesCardEvent(event.data.name, event.data.args);
          if (places) {
            webGate.started(event.data.args, toolCount, event.data.toolId);
            log.push({ type: "places_card", data: places });
            continue;
          }
          // 会話を分けるかのカード（#1749）も提案ではない。分けるのは利用者が押したとき。分けた会話の中では出さない
          const subsession = parseSubsessionCardEvent(event.data.name, event.data.args);
          if (subsession) {
            webGate.started(event.data.args, toolCount, event.data.toolId);
            if (subsession.card && !options.subsession) log.push({ type: "subsession_card", data: subsession.card });
            continue;
          }
          // ウェブの読み取りの依頼（#1574）は提案ではない。受けるのは道具の結果が届いてから（URLは引数から取らない）
          webGate.started(event.data.args, toolCount, event.data.toolId);
          if (parseWebTaskCall(event.data.args)) continue;
          // 提案は確認カードにして流す。生の呼び出し（引数）はブラウザへ渡さない
          if (parseProposalEvent(event.data.name, event.data.args)) {
            try {
              const proposal = await ingestStreamToolStart({
                userId: user.id,
                sessionId: currentSessionId,
                callId: `${turnId ?? "turn"}:${toolCount}`,
                name: event.data.name,
                args: event.data.args,
                mailId: proposalMailId,
              });
              if (proposal) {
                proposalsCreated += 1;
                log.push({ type: "proposal", data: { proposal: await withMails({ id: user.id, email: options.userEmail }, proposal) } });
              }
            } catch (error) {
              console.error("[aide-bot] Hermesの提案を保存できなかった", error instanceof Error ? error.message : error);
            }
          }
          continue;
        }
      }

      if (event.type === "tool.complete") {
        if (event.data.name === WEB_SEARCH_TOOL) {
          for (const link of searchResultLinks(event.data.result)) {
            if (searchLinks.length >= SEARCH_LINKS_MAX) break;
            if (!searchLinks.some((known) => known.url === link.url)) searchLinks.push(link);
          }
        }
        if (isProposeTool(event.data.name)) {
          await receiveWebTask(webGate.completed(resultFailed(event.data.result), event.data.toolId));
          continue;
        }
        if (options.mailId && isCreateTool(event.data.name)) {
          const target = createdLinkTarget(event.data.name, takeByToolId(createCalls, event.data.toolId)?.args, event.data.result);
          if (target) await linkCreatedToMail({ id: user.id, email: options.userEmail }, options.mailId, target);
        }
        if (isAutoWriteTool(event.data.name) && event.data.name) {
          await recordAutoAction({
            userId: user.id,
            sessionId: currentSessionId,
            tool: knownToolKey(event.data.name) ?? event.data.name,
            ok: !resultFailed(event.data.result),
          });
        }
      }

      if (event.type === "message.complete") {
        await recordHermesTurnUsage(user.id, event.data.usage);
        ending = event.data.status === "interrupted" ? "interrupted" : "complete";
      }
      if (event.type === "error") ending = "error";
      if (event.type === "reasoning.delta" || event.type === "tool.progress") {
        // 中身は画面に出さない。動いていることだけを間引いて知らせる（#1358。「最後の動き」）
        if (now - lastActivityEvent >= ACTIVITY_EVENT_INTERVAL_MS) {
          lastActivityEvent = now;
          log.push({ type: "activity", data: {} });
        }
        continue;
      }

      log.push(event);
      if (unattendedRun) {
        if (turnId && (event.type === "clarify" || event.type === "approval")) await declineUnattended(turnId, log, event);
        continue;
      }
      // 見ていない間に質問が来た。答える時間（既定300秒）のうちに開いてもらう
      if (event.type === "clarify" && !log.watching) await notifyReply(user.id, currentSessionId, "question", options.subsession);
    }
  } catch (error) {
    // ブリッジ側の失敗。画面が残っていれば（または戻れば）エラーとして届く
    console.error("[aide-bot] Hermesのストリームが途中で切れた", error instanceof Error ? error.message : error);
    log.push({ type: "error", data: { reason: "hermes_down", message: "秘書との接続が途中で切れました。" } });
    ending = "error";
  } finally {
    for (const receipt of webGate.finish()) await receiveWebTask(receipt);
    // 画面が見ていない間に終わった（閉じた・別アプリへ移った）。「止める」で終えた回は知らせない
    const unattended = !log.watching;
    if (turnId) {
      releaseTurn(turnId);
      expireTurnLog(turnId);
    }
    log.finish();
    // 中断・失敗の回も、送った発言はHermesに残るので印を付ける
    if (options.markMain && currentSessionId && options.userText) await recordTurnMark(user.id, currentSessionId, options.userText, options.markMailId ?? null);
    // 会話の題名を会話全体の要約へ付け直す（#1347）。待たない。中断・失敗の回は対象外
    if (ending === "complete" && currentSessionId) summarizeSessionTitleSoon(user.id, currentSessionId);
    if (proposalsCreated > 0) await notifyPending(user.id, proposalsCreated, options.subsession ? currentSessionId : null);
    if (unattendedRun) await unattendedRun.onEnd({ ending, blockedTool }).catch((error) => console.error("[aide-bot] 定期実行の後始末に失敗した", error instanceof Error ? error.message : error));
    else if (unattended && (ending === "complete" || ending === "error")) await notifyReply(user.id, currentSessionId, ending, options.subsession);
    // 記憶・スキルの案を、確認に通るものだけ自動で登録する（#1362）。会話の後の自動見直しの分のため、90秒後にもう1回見る。
    // 確認待ちに残った案・自動で登録した案の通知もここから出る（保留の無い回は何も送らない）
    if (profileOwner) await autoRegisterAfterTurn(user.id);
  }
}

async function stopTurn(turnId: string): Promise<void> {
  try {
    await (await hermesClient()).interrupt(turnId);
  } catch (error) {
    console.error("[aide-bot] 定期実行を中断できなかった", error instanceof Error ? error.message : error);
  }
}

/** 無人の回の質問はすべてスキップ、承認は拒否する（答える人がいないので、待たせない）。 */
async function declineUnattended(turnId: string, log: TurnLog<RelayEvent>, event: Extract<BridgeEvent, { type: "clarify" | "approval" }>): Promise<void> {
  try {
    const client = await hermesClient();
    const { requestId } = event.data;
    if (event.type === "approval") {
      await client.answerApproval(turnId, requestId, "deny");
      log.push({ type: "answered", data: { requestId, choice: "deny" } });
    } else {
      const answers = Object.fromEntries(event.data.questions.map((question) => [question.qid, null]));
      await client.answerClarify(turnId, requestId, answers);
      log.push({ type: "answered", data: { requestId, answers } });
    }
  } catch (error) {
    console.error("[aide-bot] 定期実行の確認に答えられなかった", error instanceof Error ? error.message : error);
  }
}

function isCreateTool(name: string | undefined): boolean {
  const key = knownToolKey(name);
  return key === "create_task" || key === "create_event";
}

/**
 * 画面を見ていない間の返答・質問を知らせる（#1150）。押すとその会話を開く。返答の中身は載せない（配信サービスを通るため）。
 * 種類 `hermes-reply` がオフなら送らない。
 */
async function notifyReply(userId: string, sessionId: string, kind: "complete" | "error" | "question", subsession = false): Promise<void> {
  try {
    if (!(await isPushKindEnabled(userId, "hermes-reply"))) return;
    const text = {
      complete: { title: "秘書の返答が届きました", body: "チャットを開いて、結果を確かめてください。" },
      error: { title: "秘書の実行が途中で止まりました", body: "チャットを開いて、どこまで進んだか確かめてください。" },
      question: { title: "秘書が確認したいことがあります", body: "5分以内にチャットを開いて、選択肢から答えてください。" },
    }[kind];
    await sendPushToUser(userId, {
      ...text,
      url: chatUrlOf(sessionId, subsession),
      tag: kind === "question" ? "hermes-question" : "hermes-reply",
    }, { kind: "hermes-reply" });
  } catch (error) {
    console.error("[aide-bot] Hermesの返答の通知を送れなかった", error instanceof Error ? error.message : error);
  }
}

/** 確認待ちがあることを知らせる（1ターンにつき1回。押すとチャットを開くだけ。種類がオフなら送らない）。 */
async function notifyPending(userId: string, count: number, subsessionId: string | null): Promise<void> {
  try {
    if (!(await isPushKindEnabled(userId, "hermes-approval"))) return;
    await sendPushToUser(userId, {
      title: "確認待ちがあります",
      body: count === 1 ? "秘書の提案が1件、確認を待っています。" : `秘書の提案が${count}件、確認を待っています。`,
      url: subsessionId ? chatUrlOf(subsessionId, true) : "/chat",
      tag: "hermes-approval",
    }, { kind: "hermes-approval" });
  } catch (error) {
    console.error("[aide-bot] 確認待ちの通知を送れなかった", error instanceof Error ? error.message : error);
  }
}

/** 通知を押したときに開く画面。 */
function chatUrlOf(sessionId: string, subsession: boolean): string {
  if (!sessionId || !SESSION_ID_PATTERN.test(sessionId)) return "/chat";
  return subsession ? `/chat/sub/${encodeURIComponent(sessionId)}` : `/chat?session=${encodeURIComponent(sessionId)}`;
}
