import { NextResponse } from "next/server";

import { getCurrentUser } from "@/lib/auth-user";
import { isHermesProfileOwner, PROFILE_OWNER_ONLY_MESSAGE } from "@/lib/hermes/profile-owner";
import { hermesClient } from "@/lib/hermes/client";
import { HermesError } from "@/lib/hermes/client-core";
import { SESSION_ID_PATTERN, type BridgeEvent } from "@/lib/hermes/contract";
import { describeHermesError, RATE_LIMITED, SESSION_BUSY_RUNNING } from "@/lib/hermes/errors";
import { markNotesReported, pendingHermesNotes } from "@/lib/hermes/proposals";
import { checkImageBase64, IMAGE_ONLY_TEXT, imageNotice, parseTurnImages, TURN_IMAGE_MAX_COUNT } from "@/lib/hermes/image-core";
import { uploadIssueImages } from "@/lib/hermes/issue-image";
import { issueImageFailure, issueImageNotice, issueImagePrompt } from "@/lib/hermes/issue-image-core";
import { buildPrompt } from "@/lib/hermes/prompt-attachment";
import type { RelayEvent } from "@/lib/hermes/stream-view";
import { beginReceipt, isSendId, settleReceipt, startReceipt, stopReceipt } from "@/lib/hermes/send-receipt";
import { sessionTitleFrom } from "@/lib/hermes/session-title";
import { claimHermesSession, ownsHermesSession } from "@/lib/hermes/session-owner";
import { registerTurn } from "@/lib/hermes/turn-owners";
import { activeTurnOfSession, registerTurnLog, TurnActivity, TurnLog, type ActiveTurnInfo } from "@/lib/hermes/turn-pump";
import { TURN_ID_HEADER } from "@/lib/hermes/turn-header";
import { pumpTurn } from "@/lib/hermes/turn-runner";
import { streamOf } from "@/lib/hermes/turn-stream";
import { readJsonObject } from "@/lib/json-body";
import { parseSpokenAt } from "@/lib/timer/spoken";
import { parseChatLocation } from "@/lib/weather/chat-context-core";
import { markTodayInjected, todayContextFor } from "@/lib/hermes/today-context";
import { weatherContextFor } from "@/lib/weather/chat-context";
import { linkSessionToMail, mailContextFor, mailOfSession } from "@/lib/hermes/mail-context";
import { isMailMessageId } from "@/lib/mail/contract";
import { markWebNotesReported, pendingWebNotes } from "@/lib/web-task/store";
import { currentMainSession, demoteMainSession, lockMainSession, mainSessionIds, promoteMainSession, recordMainTurn, resolveMainSession } from "@/lib/hermes/main-session";
import { markQuakeNotesReported, markScheduleNotesReported, pendingQuakeNotes, pendingScheduleNotes } from "@/lib/hermes/timeline";
import { recentMailOfSession } from "@/lib/hermes/turn-mark";
import { readSubsession, subsessionContext, type SubsessionCardRequest } from "@/lib/subsession/core";
import { findSubsession, recordSubsessionTurn } from "@/lib/subsession/store";

/**
 * チャットの1ターン（#794）。ブラウザ → ここ → ブリッジ（`hermesClient().startTurn()`）のSSE中継。設計は `docs/hermes-route.md`・`docs/hermes-actions.md`。
 *
 * - ブラウザへトークンもsubpcの名前も渡さない。イベントはここで読み替えてから流す
 * - ブリッジのストリームの読み替え・通知は `lib/hermes/turn-runner.ts`（定期実行〔#1363〕と共用）
 * - `morrow_propose_action` の呼び出しは、確認カード（`HermesProposal`）を保存して `proposal` イベントに置き換える
 * - 取り消せる書き込みの `tool.complete` は、道具名と成否だけを記録する（引数・結果の本文は残さない）
 * - **画面の接続が切れてもターンは続く**（#1000。溜め `turn-pump.ts` と `turns/<id>/events` で続きを受け直す）。「止める」・1ターンの上限で止まる
 * - 画面を見ていない間に終わった・質問（`clarify`）が来たときは「チャットの返答」（`hermes-reply`）を通知する（#1150）
 * - 最初のイベントは `turn`（ブリッジの契約）。レスポンス前に受けてidを `x-hermes-turn-id` で渡す（#1005）
 * - `issueImages: true` の回は、添付画像をIssueDeckへ保存してURLを発言へ添える（#1282）。保存できなければターンを始めない
 * - 使用量はターンの終わりに1行（`recordHermesTurnUsage()`。#737）
 * - 同じ会話でターンが実行中なら409（`session_busy`）に `activeTurn` を添える。画面はそのターンへつなぎ直して進み具合を出す（#1358）。
 *   Morrowが把握している回は、画像の保存（#1282）やブリッジへの問い合わせより前に断る
 * - `main: true` は会話1本の本流（#1564）。続けるセッションはサーバーが利用者ごとに決め（`sessionId` は見ない）、日付・間・入力量で
 *   区切るときは作業メモを更新して新しいセッションへ引き継ぐ（`main-session.ts`）。作業メモは毎回発言の先頭へ添える
 * - `mailId` 付きの発言には、そのメールの件名・本文・紐づけ済みの予定・タスクを添える（#1284）。本流では会話ではなく発言へ
 *   結ぶ（`ChatTurnMark`。#1614）。その回と、10分以内の続きで作った予定・タスクは「紐づけた予定・タスク」へ載せる（由来 `chat`）
 * - `spokenAt` は画面が送る発言の送信時刻（#1846）。タイマー・ストップウォッチのカードへ写すだけで保存しない
 * - `sendId` は画面が付ける送信id（#1763）。応答の前に通信が切れた画面が `receipts/<id>` で届いたかを確かめる
 * - `sub` は分けた会話（#1749）。`{ id }` で続け、`{ title, summary? }` で新しく始める。本流の区切り・伝言・テーマは使わない
 * - 本流では、前の発言のあとに届いた定期実行の結果も添える（#1614）。現行のセッションがHermesに無ければ新しく始め直す
 */

export const dynamic = "force-dynamic";
/** ブリッジの1ターン上限（30分。#1150）＋余裕。 */
export const maxDuration = 1860;

const MAX_TEXT = 4000;
const MIN_INTERVAL_MS = 3000;
const lastStarts = new Map<string, number>();

export async function POST(request: Request) {
  // 本流の順番待ち（#1572）は、ターンの開始を記録して応答を返すまで持つ。どの経路で抜けても放す
  let release: (() => void) | null = null;
  // 送信の受付状況（#1763）。ターンを始めずに抜けた回は「送っていない」にする
  let settle: (() => void) | null = null;
  try {
    return await startTurnResponse(
      request,
      async (userId) => {
        release = await lockMainSession(userId);
      },
      (userId, sendId) => {
        beginReceipt(userId, sendId);
        settle = () => settleReceipt(userId, sendId);
      },
    );
  } finally {
    (settle as (() => void) | null)?.();
    (release as (() => void) | null)?.();
  }
}

async function startTurnResponse(
  request: Request,
  holdMain: (userId: string) => Promise<void>,
  receive: (userId: string, sendId: string) => void,
) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "ログインが必要です。" }, { status: 401 });
  // 共有morrow profileの記憶は会話の開始時にHermesへ注入される。持ち主以外にターンを始めさせない（#1181）
  if (!isHermesProfileOwner(user)) return NextResponse.json({ error: PROFILE_OWNER_ONLY_MESSAGE }, { status: 403 });

  const body = await readJsonObject(request);
  const sendId = isSendId(body?.sendId) ? body.sendId : null;
  if (sendId) receive(user.id, sendId);
  // 添付画像（#1157）。検証して渡すだけで、DB・ログには残さない。形が違う・大きすぎるときは理由を返す
  const images = parseTurnImages(body?.images);
  if (!images) {
    const list = Array.isArray(body?.images) ? (body.images as { data?: unknown }[]) : [];
    const reason =
      list.length > TURN_IMAGE_MAX_COUNT
        ? `画像は${TURN_IMAGE_MAX_COUNT}枚までです。`
        : (list.map((item) => checkImageBase64(item?.data)).find((check) => !check.ok) as { reason: string } | undefined)?.reason ?? "画像を読み取れませんでした。";
    return NextResponse.json({ error: reason, kind: "invalid" }, { status: 400 });
  }
  // 画像だけを送ったときの既定の指示
  const text = typeof body?.text === "string" && body.text.trim() !== "" ? body.text.trim() : images.length > 0 ? IMAGE_ONLY_TEXT : "";
  const sessionId = body?.sessionId;
  const mailId = body?.mailId;
  if (mailId !== undefined && mailId !== null && !isMailMessageId(mailId)) {
    return NextResponse.json({ error: "メールを指定できませんでした。", kind: "invalid" }, { status: 400 });
  }
  if (
    text === "" ||
    text.length > MAX_TEXT ||
    (sessionId !== undefined && sessionId !== null && (typeof sessionId !== "string" || !SESSION_ID_PATTERN.test(sessionId)))
  ) {
    return NextResponse.json(
      { error: text.length > MAX_TEXT ? `指示は${MAX_TEXT}文字までです。` : "指示を入力してください。", kind: "invalid" },
      { status: 400 },
    );
  }
  // 分けた会話（#1749）。続きは持ち主の行だけ、新規は題名が要る
  let subStart: SubsessionCardRequest | null = null;
  let subId: string | null = null;
  if (body?.sub !== undefined && body.sub !== null) {
    const id = (body.sub as { id?: unknown }).id;
    if (typeof id === "string") {
      if (!SESSION_ID_PATTERN.test(id) || !(await findSubsession(user.id, id).catch(() => null))) {
        return NextResponse.json({ error: "この会話は見つかりません。", kind: "invalid" }, { status: 404 });
      }
      subId = id;
    } else {
      subStart = readSubsession(body.sub);
      if (!subStart) return NextResponse.json({ error: "会話の題名がありません。", kind: "invalid" }, { status: 400 });
    }
  }
  const isSub = subId !== null || subStart !== null;
  // 継続は、その利用者のセッションだけ（#937）。他人のもの・持ち主不明のidは新規会話として始める
  const useMain = !isSub && body?.main === true;
  const requested = typeof sessionId === "string" ? sessionId : undefined;
  const owned = isSub ? (subId ?? undefined) : !useMain && requested && (await ownsHermesSession(user.id, requested).catch(() => false)) ? requested : undefined;

  // 同じ会話で実行中のターンがある（#1358）。消せない画像の保存（#1282）より前に断り、つなぎ直す先を渡す
  const known = useMain ? (await currentMainSession(user.id).catch(() => null))?.sessionId : owned;
  const running = known ? activeTurnOfSession(user.id, known) : null;
  if (running) return sessionBusy(running);

  // ターンの開始は利用者ごとに3秒に1回（#726）。区切りの要約より前に断る
  const now = Date.now();
  const last = lastStarts.get(user.id);
  if (last !== undefined && now - last < MIN_INTERVAL_MS) {
    return NextResponse.json({ error: RATE_LIMITED.message, kind: RATE_LIMITED.kind }, { status: RATE_LIMITED.status });
  }
  lastStarts.set(user.id, now);

  // 本流（#1564）は、続けるセッション・区切り・作業メモをサーバーが決める。端末の記憶は使わない
  let main: Awaited<ReturnType<typeof resolveMainSession>> | null = null;
  if (useMain) {
    await holdMain(user.id);
    // 順番を待つ間に画面が中断した。区切りもせずに終える
    if (request.signal.aborted) {
      lastStarts.delete(user.id);
      return new Response(null, { status: 499 });
    }
    main = await resolveMainSession(user.id).catch((error) => {
      console.error("[aide-bot] 本流のセッションを決められなかった", error instanceof Error ? error.message : error);
      return null;
    });
    if (!main) {
      lastStarts.delete(user.id);
      return NextResponse.json({ error: "会話を始められませんでした。もう一度お試しください。", kind: "hermes_down" }, { status: 502 });
    }
  }
  let continuing = main ? main.sessionId : owned;
  // 待つ間に先の送信がターンを始めていた
  const startedMeanwhile = main?.sessionId ? activeTurnOfSession(user.id, main.sessionId) : null;
  if (startedMeanwhile) return sessionBusy(startedMeanwhile);
  // 本流は、区切り前のセッション宛ての伝言も渡す。区切った後に承認・取り下げた分が残らないようにする（#1586）
  const notesSessions = main ? await mainSessionIds(user.id).catch(() => []) : [];
  if (continuing) notesSessions.push(continuing);

  // 利用者が「Issueに貼る」をオンにした回だけ、画像をIssueDeckへ保存する（#1282）。失敗したら送らない（画像の欠けたIssueを作らせない）
  let issueUrls: string[] = [];
  if (body?.issueImages === true && images.length > 0) {
    const uploaded = await uploadIssueImages(user.id, images);
    if (!uploaded.ok) {
      lastStarts.delete(user.id);
      return NextResponse.json({ error: issueImageFailure(uploaded.reason), kind: "invalid" }, { status: 502 });
    }
    issueUrls = uploaded.urls;
  }

  // メール本文の画面から始めた会話（#1284）。新しい会話の最初の発言だけに添える
  // 本流（#1564）は会話が続くので、メールから頼むたびに文脈を添える（会話をメールへは結ばない）
  const startMail = !isSub && (useMain || !continuing) && typeof mailId === "string" ? mailId : null;
  // 前準備は互いに依存しないので並行して進める（#1356）。
  // - 前の発言以降に実行・取り下げされた提案は、先頭に付けてHermesへ伝える（送れたら伝達済みにする）
  // - 天気について聞く指示なら、現在地（無ければ自宅）の予報を添える（#930。失敗してもターンは止めない）
  // - 予定・タスクなど今日の状態を聞く指示なら、取得済みの値を添える（#1149。同じ会話・同じ日は一度だけ。失敗してもターンは止めない）
  const [mail, continuingMail, notes, webNotes, weatherContext, todayContext, scheduleNotes, quakeNotes] = await Promise.all([
    startMail ? mailContextFor(user, startMail) : null,
    !continuing ? null : useMain ? (startMail ? null : recentMailOfSession(user.id, continuing)) : mailOfSession(user.id, continuing),
    notesSessions.length > 0 ? pendingHermesNotes(user.id, notesSessions) : { text: "", ids: [] as string[] },
    // ウェブを読む作業役の結果（#1574）は、次の発言で1回だけ秘書へ伝える
    notesSessions.length > 0 ? pendingWebNotes(user.id, notesSessions) : { text: "", ids: [] as string[] },
    weatherContextFor(user.id, text, parseChatLocation(body?.location)),
    todayContextFor(user.id, continuing, text),
    // 定期実行の結果（#1614）は、本流の次の発言で1回だけ秘書へ伝える
    useMain ? pendingScheduleNotes(user.id) : { text: "", ids: [] as string[] },
    // 地震の通知（#1703）も同じく、本流の次の発言で1回だけ伝える
    useMain ? pendingQuakeNotes(user.id) : { text: "", ids: [] as string[] },
  ]);
  // メールが読めなければ会話を始めない（メールの無い会話にしない）
  if (mail && !mail.ok) {
    lastStarts.delete(user.id);
    return NextResponse.json({ error: mail.message, kind: "invalid" }, { status: 502 });
  }
  const mailContext = mail?.ok ? mail : null;
  // 予定・タスクを作ったときに紐づけるメール（続きの会話は、結ばれていれば）
  const linkedMail = startMail ?? continuingMail;

  const prompt = buildPrompt(
    [subStart ? subsessionContext(subStart) : null, main?.context, mailContext?.prompt, notes.text, webNotes.text, scheduleNotes.text, quakeNotes.text, weatherContext?.prompt, todayContext?.prompt, images.length > 0 ? imageNotice(images.length) : null, issueUrls.length > 0 ? issueImagePrompt(issueUrls) : null],
    text,
  );

  let events: AsyncGenerator<BridgeEvent>;
  try {
    const client = await hermesClient();
    // 準備の間に画面が中断した（止める・新しい会話・画面離脱）。指示をHermesへ送らずに終える（#1356）。
    // 画面は文を入力欄へ戻すので、ここで送ると同じ指示が2回会話に載る
    if (request.signal.aborted) {
      lastStarts.delete(user.id);
      return new Response(null, { status: 499 });
    }
    const startWith = (sessionId: string | undefined) =>
      client.startTurn({
        ...(sessionId ? { sessionId } : { ...(subStart ? { title: subStart.title } : sessionTitleFrom(text) ? { title: sessionTitleFrom(text) } : {}) }),
        text: prompt,
        ...(images.length > 0 ? { images } : {}),
      });
    try {
      events = await startWith(continuing);
    } catch (error) {
      // 本流の現行がHermesに無い（#1614）。「新しい会話」の操作は無いので、ここで外して始め直す
      if (!useMain || !continuing || !(error instanceof HermesError) || error.kind !== "no_session") throw error;
      await demoteMainSession(user.id, continuing);
      continuing = undefined;
      events = await startWith(undefined);
    }
  } catch (error) {
    // 送れなかった指示は溜めない。画面が入力欄へ戻す（#726）
    lastStarts.delete(user.id);
    const kind = error instanceof HermesError ? error.kind : "unreachable";
    if (kind === "rejected" || kind === "not_configured") console.error(`[aide-bot] Hermesブリッジの設定に問題がある（${kind}）`);
    else if (!(error instanceof HermesError)) console.error("[aide-bot] Hermesのターンを始められなかった", error instanceof Error ? error.message : error);
    // ブリッジが実行中と答えた。Morrowが把握していれば、つなぎ直す先を渡す（#1358）
    const active = kind === "session_busy" && continuing ? activeTurnOfSession(user.id, continuing) : null;
    if (active) return sessionBusy(active);
    const failure = describeHermesError(kind);
    return NextResponse.json({ error: failure.message, kind: failure.kind }, { status: failure.status });
  }
  await markNotesReported(user.id, notes.ids);
  await markWebNotesReported(user.id, webNotes.ids);
  await markScheduleNotesReported(user.id, scheduleNotes.ids);
  await markQuakeNotesReported(user.id, quakeNotes.ids);

  // ブリッジのストリームはブラウザの接続と無関係に読み切る（#1000）。画面が離れても（iOSで別アプリへ移るなど）ターンは続き、
  // 戻った画面は `turns/<id>/events` で続きを受ける。止めるのは「止める」と1ターンの上限だけ
  const log = new TurnLog<RelayEvent>();
  // 実行中の表示（#1358）の時刻はサーバー基準で持つ
  const activity = new TurnActivity();
  if (mailContext) log.push({ type: "notice", data: { text: mailContext.label } });
  if (issueUrls.length > 0) log.push({ type: "notice", data: { text: issueImageNotice(issueUrls.length) } });
  if (weatherContext) log.push({ type: "notice", data: { text: weatherContext.label } });
  if (todayContext) log.push({ type: "notice", data: { text: todayContext.label } });

  // 最初の `turn` イベントをレスポンスより前に受け、ターンIDをヘッダーで渡す（#1005）。
  // 本文を読み始める前の「止める」・画面離脱でも、画面がinterruptと再接続に使うidを持てる
  let turnId: string | null = null;
  let sessionIdOfTurn = continuing ?? "";
  let rest: AsyncGenerator<BridgeEvent> = events;
  try {
    const first = await events.next();
    if (!first.done && first.value.type === "turn") {
      const turn = first.value;
      turnId = turn.data.turnId;
      sessionIdOfTurn = turn.data.sessionId;
      // 始まったセッションを利用者へ結びつける（#937）。DBの失敗で結べない回は後の継続が新規会話になるだけで、ターンは止めない
      const claimed = await claimHermesSession(user.id, sessionIdOfTurn).catch((error) => {
        console.error("[aide-bot] Hermesセッションの持ち主を記録できなかった", error instanceof Error ? error.message : error);
        return null;
      });
      if (claimed === false) {
        // すでに別の利用者のセッション。idをブラウザへ渡さず、ターンも続けない
        console.error("[aide-bot] 別の利用者のHermesセッションidが返った");
        await (await hermesClient()).interrupt(turn.data.turnId).catch(() => {});
        void events.return(undefined).catch(() => {});
        lastStarts.delete(user.id);
        return NextResponse.json({ error: "会話を始められませんでした。もう一度お試しください。", kind: "hermes_down" }, { status: 502 });
      }
      if (useMain) {
        // 新しく作った回は本流の現行にし、送った入力量を数える。失敗しても次の送信で本流が決まり直るだけで、ターンは止めない
        await (continuing ? Promise.resolve() : promoteMainSession(user.id, sessionIdOfTurn))
          .then(() => recordMainTurn(user.id, sessionIdOfTurn, prompt.length))
          .catch((error) => console.error("[aide-bot] 本流のセッションの記録に失敗した", error instanceof Error ? error.message : error));
      } else if (isSub) {
        await recordSubsessionTurn(user.id, sessionIdOfTurn, subStart?.title ?? null).catch((error) =>
          console.error("[aide-bot] 分けた会話の記録に失敗した", error instanceof Error ? error.message : error),
        );
      } else if (startMail) await linkSessionToMail(user.id, sessionIdOfTurn, startMail);
      if (todayContext) markTodayInjected(user.id, sessionIdOfTurn, todayContext.day);
      registerTurn(turnId, user.id);
      registerTurnLog(turnId, user.id, log as TurnLog<unknown>, { sessionId: sessionIdOfTurn, activity, userText: text });
      log.push(turn);
      // 本文が届く前に画面が離れていた（止める・新しい会話・画面離脱）。ターンの存在を知らせる先が無いので、ここで止める
      let stopped = false;
      if (request.signal.aborted) {
        try {
          await (await hermesClient()).interrupt(turnId);
          stopped = true;
        } catch {
          // 止められなくても、読み切りと後始末はpumpが行う
        }
      }
      // 受付状況（#1763）は、止めるかを決めてから知らせる（溜めは登録済みなので、確かめた画面はすぐ続きを受けられる）
      if (sendId) {
        if (stopped) stopReceipt(user.id, sendId);
        else startReceipt(user.id, sendId, turnId);
      }
    } else if (!first.done) {
      rest = (async function* () {
        yield first.value;
        yield* events;
      })();
    }
  } catch (error) {
    console.error("[aide-bot] Hermesのターンの開始を読めなかった", error instanceof Error ? error.message : error);
    lastStarts.delete(user.id);
    return NextResponse.json({ error: "秘書との接続が途中で切れました。", kind: "hermes_down" }, { status: 502 });
  }
  // 最初のイベントが `turn` でない回も、ターンは始まっている
  if (sendId && !turnId) startReceipt(user.id, sendId, null);
  void pumpTurn({
    events: rest,
    log,
    userId: user.id,
    userEmail: user.email,
    profileOwner: isHermesProfileOwner(user),
    turnId,
    sessionId: sessionIdOfTurn,
    // 提案（家計簿の元メールidの補完など）には、この発言に添えたメールだけを使う。続きの発言へは広げない
    mailId: linkedMail,
    proposalMailId: useMain ? startMail : linkedMail,
    markMain: useMain,
    subsession: isSub,
    markMailId: useMain ? startMail : null,
    activity,
    userText: text,
    spokenAt: parseSpokenAt(body?.spokenAt),
  });

  return new Response(streamOf(log, 0), {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-store, no-transform",
      "x-accel-buffering": "no",
      ...(turnId ? { [TURN_ID_HEADER]: turnId } : {}),
    },
  });
}

/** 実行中で送れなかった（#1358）。画面はこのターンへつなぎ直す。 */
function sessionBusy(activeTurn: ActiveTurnInfo): NextResponse {
  return NextResponse.json({ error: SESSION_BUSY_RUNNING, kind: "session_busy", activeTurn }, { status: 409 });
}
