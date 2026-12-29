"use client";

import { ListTree, Loader2 } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from "react";
import { createPortal } from "react-dom";

import { HEADER_ICON_BUTTON, useHeaderSlot, useHeaderStatusSlot } from "@/components/chat/header-actions";
import { ChatComposer } from "@/components/hermes/chat-composer";
import { ChatItemView, ChatTimeLabel, ThinkingChip } from "@/components/hermes/chat-items";
import { ChatReviews } from "@/components/hermes/chat-reviews";
import { ChatgptQuotaGauge } from "@/components/hermes/chatgpt-quota-gauge";
import { NextChips } from "@/components/hermes/next-chips";
import { SecretaryGreeting } from "@/components/hermes/secretary-greeting";
import { SUBSESSIONS_CHANGED_EVENT } from "@/components/chat/use-subsessions";
import type { SubsessionCardRequest } from "@/lib/subsession/core";
import { clearSubsessionDraft, peekSubsessionDraft, saveSubsessionDraft } from "@/lib/subsession/draft";
import { dayLabel, jstDayKey } from "@/lib/day-key";
import { firstOpenToday, markGreetedToday } from "@/lib/hermes/greeting-core";
import { nextChipsOf } from "@/lib/hermes/next-chips-core";
import { useImageAttachments, type AttachedImage } from "@/components/hermes/image-attach";
import { MAIL_PREPARING_LABEL, PendingSend, QueuedSends, SENDING_LABEL } from "@/components/hermes/pending-send";
import { ProposalCard } from "@/components/hermes/proposal-card";
import { MailNotice } from "@/components/mail/mail-notice";
import { useMailAction } from "@/components/mail/use-mail-action";
import { locateOnce } from "@/lib/geolocation";
import { isAideHealth, type AideHealth } from "@/lib/hermes/aide-health";
import { peekMailChatDraft, takeMailChatDraft } from "@/lib/hermes/mail-chat-draft";
import { AideAlert } from "./aide-alert";
import { describeHermesError, type ChatConnection } from "@/lib/hermes/errors";
import type { ActiveTurnInfo } from "@/lib/hermes/turn-pump";
import { widgetText } from "@/lib/hermes/widget-text";
import {
  addPendingInterrupt,
  deliverInterrupts,
  listPendingInterrupts,
  sendInterrupt,
  startInterruptFlush,
  type InterruptStorage,
} from "@/lib/hermes/interrupt-queue";
import { readTurnIdHeader } from "@/lib/hermes/turn-header";
import type { HermesErrorKind } from "@/lib/hermes/client-core";
import type { ProposalView } from "@/lib/hermes/proposal-core";
import { nextRestoreDelay, shouldRetryRestore } from "@/lib/hermes/restore-retry";
import { confirmDelivery, fetchReceipt, newSendId } from "@/lib/hermes/send-confirm";
import {
  browserStorage,
  clearActiveTurn,
  loadChatSnapshot,
  loadSendQueue,
  saveSendQueue,
  saveActiveTurn,
  saveChatSnapshot,
  saveUnsentText,
  takeUnsentText,
  peekActiveTurn,
} from "@/lib/hermes/session-memory";
import type { ClarifyAnswer } from "@/lib/hermes/contract";
import { readSseEvents } from "@/lib/hermes/sse";
import {
  canAutoSend,
  mergedText,
  nextQueueId,
  QUEUE_SEND_INTERVAL_MS,
  takeBatch,
  type QueuedMessage,
} from "@/lib/hermes/send-queue-core";
import { markSentHere } from "@/lib/timer/spoken";
import { IMAGE_ONLY_TEXT, TURN_IMAGE_MAX_COUNT } from "@/lib/hermes/image-core";
import { mentionsWeather } from "@/lib/weather/chat-context-core";
import {
  addNotice,
  addNoticeOnce,
  answerApproval,
  attachTurn,
  beforeSent,
  busyIndicator,
  correctTurnTimes,
  dayBreaks,
  timeLabels,
  focusItemId,
  mergeLatest,
  prependTimeline,
  refreshProposals,
  removeItem,
  userTextBefore,
  answerClarify,
  applyEvent,
  endTurn,
  initialChatState,
  widgetReply,
  RELAY_EVENT_TYPES,
  removeNotice,
  restoreWebTasks,
  sentImageSrc,
  startTurn,
  updateProposal,
  type ChatState,
  type RelayEvent,
} from "@/lib/hermes/stream-view";
import { timelineQuery, type TimelineCursor, type TimelinePage } from "@/lib/hermes/timeline-core";

/**
 * チャット画面（#794）。Hermes Agentへ指示し、返答・道具の実行・確認カードを見る。
 *
 * **会話は1本（#1614）。** どの裏のセッションを続けるかはサーバーが決め（`main: true`）、開くと区切りをまたいだ
 * 末尾を `GET /api/hermes/main/messages` から出す。上へ遡ると古い分を読み足す。会話の本文はMorrowのサーバーに残さず、
 * 端末にも保存しない（画面遷移の控えだけメモリに持つ。`session-memory.ts`）。
 * 画面を閉じてもターンはMorrowのサーバーで続く（#1000）。見ていない間に終わったら「返答が届きました」を通知し、
 * 押すと `?session=` でその位置へ移る（#1150）。確認待ちは保存されているので、開き直せば承認できる。
 * 開いた会話・送れなかった（実行中で断られた）会話に実行中のターンがあれば、そこへつなぎ直して状況を出す（#1358）。
 * 表示済みの画面も、画面遷移で戻った・アプリへ戻った・回線が戻ったときに末尾を取り直し（別の端末の分を足す）、
 * 実行中のターンがあればつなぎ直す（#1367）。
 */

type Props = {
  /** 画面遷移の控えを利用者と結ぶ鍵（別の利用者の控えを出さない）。 */
  userId: string;
  /** 前の会話から残っている確認待ち（開いた時点でDBにあるもの）。 */
  initialPending: ProposalView[];
  /** 開いたときに移る位置（#1614。通知の `/chat?session=<id>`）。サーバーが会話1本の中にあると確かめた値だけが渡る。 */
  focusSessionId?: string | null;
  /** その会話の中の、どの発言へ移るか（テーマの「会話の中で見る」。#1626）。 */
  focusAt?: number | null;
  /** テーマの一覧への入口をヘッダーに出す（#1626）。 */
  showThreads?: boolean;
  /**
   * メール本文の画面から頼む（#1284。`/chat?mail=<id>`）。サーバーが持ち主を確かめたメールだけが渡る。
   * メールの画面で書いた頼みごと（`mail-chat-draft.ts`）があれば自動で送り、その発言に `mailId` を付ける。
   */
  startMail?: MailBand | null;
  /**
   * 分けた会話（#1749）。指定すると本流ではなくこの会話を出す。`sessionId` がnullは確認カードを押した直後で、
   * 端末の控え（`subsession/draft.ts`）の発言を送ってから、実際のidを得る。
   */
  sub?: { sessionId: string | null; title: string | null; done: boolean };
};

/** 発言に添えるメール（#1284）。件名が取れなければnull（リンクだけ出す）。 */
type MailBand = { id: string; subject: string | null; from: string | null };

type TimelineResult =
  | { ok: true; page: TimelinePage; activeTurn: unknown }
  | { ok: false; status: number | null; kind: string | null; error: string | null };

/** 会話1本の1ページを取る（#1614）。`older` が無ければ末尾。 */
async function fetchTimeline(base: string, older: TimelineCursor | null, signal?: AbortSignal): Promise<TimelineResult> {
  try {
    const response = await fetch(`${base}${older ? `?${timelineQuery(older)}` : ""}`, { cache: "no-store", signal });
    const data = (await response.json().catch(() => null)) as (Partial<TimelinePage> & { activeTurn?: unknown; kind?: string; error?: string }) | null;
    if (!response.ok || !Array.isArray(data?.entries)) return { ok: false, status: response.status, kind: data?.kind ?? null, error: data?.error ?? null };
    return { ok: true, page: { entries: data.entries, next: data.next ?? null, currentSessionId: data.currentSessionId ?? null }, activeTurn: data.activeTurn };
  } catch {
    return { ok: false, status: null, kind: null, error: null };
  }
}

/** サーバーが返した実行中ターンの情報（#1358）。形が違えば null。 */
function activeTurnOf(value: unknown): ActiveTurnInfo | null {
  if (!value || typeof value !== "object") return null;
  const info = value as Partial<ActiveTurnInfo>;
  const num = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v >= 0;
  if (typeof info.turnId !== "string" || info.turnId === "" || !num(info.startedAgoMs) || !num(info.lastActivityAgoMs) || !num(info.events)) return null;
  const tool = info.tool && typeof info.tool === "object" && num(info.tool.agoMs) ? info.tool : null;
  return { ...(info as ActiveTurnInfo), tool, userText: typeof info.userText === "string" ? info.userText : null };
}

/** 送ってから、ターンが始まるまでの自分の発言（#1356）。 */
type Outgoing = { text: string; imageSrcs: string[]; label: string; since: number; mail: MailBand | null };

/** 秘書の処理中に送った、順番待ちの発言（#1743）。 */
type Queued = QueuedMessage<AttachedImage, MailBand>;

/** 1回の送信の中身。`queued` は順番待ちから送る回（入力欄・添付欄には触れない）。 */
type TurnPayload = { text: string; images: AttachedImage[]; issueImages: boolean; mail: MailBand | null; queued: Queued[] | null; spokenAt: number };

/** 会話の末尾と入力欄の間に空ける隙間（#1334）。 */
const LATEST_GAP = 24;

/** 接続できないときの帯の文。確認中・接続中は見出しの右下に短く出すだけ（#1307）。 */
const FAILURE_TEXT: Record<Exclude<ChatConnection, "unknown" | "ok">, string> = {
  unreachable: "秘書に届きません（DeskMiniが止まっている可能性があります）",
  hermes_down: "秘書が応答しません",
  misconfigured: "接続の設定に問題があります",
};

type ChatStatus = { state: ChatConnection; aide: AideHealth | null };

async function fetchStatus(): Promise<ChatStatus> {
  try {
    const response = await fetch("/api/hermes/status", { cache: "no-store" });
    const data = (await response.json().catch(() => null)) as { state?: ChatConnection; aide?: unknown } | null;
    if (!response.ok || !data?.state) return { state: "unreachable", aide: null };
    return { state: data.state, aide: isAideHealth(data.aide) ? data.aide : null };
  } catch {
    return { state: "unreachable", aide: null };
  }
}

/** 現在地を1回だけ取る（追跡しない。8秒で諦める。iOSの殻では端末の位置情報。#1087）。拒否・失敗・非対応はnull（サーバーが自宅の天気で代える）。 */
async function currentLocation(): Promise<{ latitude: number; longitude: number } | null> {
  const result = await locateOnce({ timeoutMs: 8000 });
  return result.status === "ok" ? { latitude: result.latitude, longitude: result.longitude } : null;
}

/** 待つ。中断されたら待ちを打ち切る。 */
function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = window.setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        window.clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

/** 画面が表に出ていて回線もあるまで待つ（裏にいる間のiOSは通信を切るので、戻るのを待ってから続きを取る。#1000）。 */
function whenReady(signal: AbortSignal): Promise<void> {
  const ready = () => document.visibilityState !== "hidden" && navigator.onLine !== false;
  if (ready()) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      if (!ready() && !signal.aborted) return;
      document.removeEventListener("visibilitychange", done);
      window.removeEventListener("online", done);
      resolve();
    };
    document.addEventListener("visibilitychange", done);
    window.addEventListener("online", done);
    signal.addEventListener("abort", done, { once: true });
  });
}

/** 続きの受け直しの間隔（ミリ秒）。尽きたら諦める。 */
const RESUME_DELAYS = [500, 1500, 3000, 6000, 10_000];

/** 「止める」が届かなかったときのお知らせ（届いたら消す。#1005・#1357）。 */
const INTERRUPT_UNDELIVERED = "止める操作が届いていません。通信が戻りしだい自動で再送します。";

/** 受け直しを諦めたときの案内。つなぎ直せたら外す（#1367。古い「受けられませんでした」を残さない）。 */
const FOLLOW_FAILED = "続きを受けられませんでした。途中まで実行された可能性があるので、結果を確認してから送り直してください。";
const RESUME_FAILED =
  "アプリを離れるなどで接続が切れ、続きを受けられませんでした。途中まで実行された可能性があるので、結果を確認してから送り直してください。";
/** 応答の前に通信が切れ、サーバーへ届いたか確かめている間の表示（#1763）。 */
const CONFIRMING_LABEL = "届いたか確認中";
const SEND_FAILED = "Morrowに接続できませんでした。もう一度試してください。";
const SEND_UNCONFIRMED =
  "Morrowに接続できず、指示が届いたか確かめられませんでした。届いていた可能性もあるので、会話を確かめてから送り直してください。";
const SEND_STOPPED = "通信が切れたため、指示は実行せずに止めました。入力欄の文を送り直してください。";
const STREAM_LOST =
  "アプリを離れるなどで接続が切れ、実行が途中で止まりました。途中まで実行された可能性があるので、結果を確認してから送り直してください。";

function interruptStorage(): InterruptStorage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

export function ChatView({ userId, initialPending, focusSessionId, focusAt, showThreads, startMail, sub }: Props) {
  const isSub = sub !== undefined;
  // 画面の控え（会話・順番待ち・入力欄）は、本流と分けた会話で分ける
  const memoryKey = isSub ? `${userId}:sub:${sub.sessionId ?? "new"}` : userId;
  // 分けた会話の題名・id。新しい会話は、控えの題名で始めて、ターンが始まったらidを持つ
  const [subDraft] = useState(() => (sub && sub.sessionId === null ? peekSubsessionDraft() : null));
  const [subId, setSubId] = useState(sub?.sessionId ?? null);
  const subIdRef = useRef(subId);
  const [done, setDone] = useState(sub?.done ?? false);
  const [doneFailed, setDoneFailed] = useState(false);
  // 返答の後に付け直された題名（#1783）
  const [renamed, setRenamed] = useState<string | null>(null);
  const subTitle = renamed ?? sub?.title ?? subDraft?.title ?? "分けた会話";
  const historyUrl = useCallback(
    () => (!isSub ? "/api/hermes/main/messages" : subIdRef.current ? `/api/hermes/subsessions/${encodeURIComponent(subIdRef.current)}/messages` : null),
    [isSub],
  );
  // 控えがあれば取り直しを待たず即表示する。画面を離れるとこのコンポーネントは捨てられるため
  const [{ snapshot, resumeFrom }] = useState(() => {
    const saved = loadChatSnapshot(memoryKey);
    // 実行中のまま離れた会話は、続きを受け直せるときだけ実行中として開く（#1000）。受け直せなければ終わった扱い
    const active = saved?.running ? peekActiveTurn(memoryKey, saved) : null;
    return { snapshot: saved && saved.running && !active ? endTurn(saved) : saved, resumeFrom: active };
  });
  // 送信の準備中に画面を離れて送られなかった指示（#1376）。戻ったら入力欄へ戻して知らせる（メールから頼む回は控えを使わない）
  const [unsent] = useState(() => {
    const text = takeUnsentText(memoryKey);
    return startMail ? null : text;
  });
  const [chat, setChat] = useState<ChatState>(() => {
    const base = snapshot ?? initialChatState;
    return unsent
      ? addNotice(base, "info", "画面を離れたため、指示を送らずに入力欄へ戻しました。届いていた可能性もあるので、会話を確かめてから送り直してください。")
      : base;
  });
  const chatRef = useRef(chat);
  const [input, setInput] = useState(unsent ?? "");
  const [sending, setSending] = useState(false);
  const inputRef = useRef(input);
  // 順番待ち（#1743）。画面を移って戻った控えがあれば引き継ぐ。`held` は自動で送らない印
  const [{ queue: savedQueue, held: savedHeld }] = useState(() => {
    const saved = loadSendQueue<Queued>(memoryKey);
    return { queue: saved.items, held: saved.held };
  });
  const [queue, setQueue] = useState<Queued[]>(savedQueue);
  const queueRef = useRef(savedQueue);
  const [held, setHeld] = useState(savedHeld);
  const heldRef = useRef(savedHeld);
  // 順番待ちから取り出して送っている途中（ターンが始まる前）の分
  const inflightRef = useRef<Queued[] | null>(null);
  const lastStartRef = useRef(0);
  // 受信の接続が閉じたことを、順番待ちの自動送信へ知らせる
  const [settled, setSettled] = useState(0);

  const updateQueue = useCallback((change: (current: Queued[]) => Queued[]) => {
    queueRef.current = change(queueRef.current);
    setQueue(queueRef.current);
  }, []);
  const hold = useCallback((value: boolean) => {
    heldRef.current = value;
    setHeld(value);
  }, []);
  // 送っている途中の発言（#1356）。メールから頼む回は、控えがあれば開いた最初の描画から出す
  const [outgoing, setOutgoing] = useState<Outgoing | null>(() => {
    const draft = startMail ? peekMailChatDraft(startMail.id) : null;
    return draft ? { text: draft.text, imageSrcs: [], label: MAIL_PREPARING_LABEL, since: Date.now(), mail: startMail ?? null } : null;
  });
  const outgoingRef = useRef(outgoing);
  // 次の発言に添えるメール（#1284）。送れたら外す
  const [attachMail, setAttachMail] = useState<MailBand | null>(startMail ?? null);
  // 「止める」で打ち切った送信（画面離脱の中断と区別する）
  const stoppedRef = useRef<AbortController | null>(null);
  // 「止める」が受信の接続を閉じた（#1357）。受け直し（follow）は、これで閉じた回だけ実行中を終える（#1358）
  const releasedRef = useRef<AbortController | null>(null);
  const [connection, setConnection] = useState<ChatConnection>("unknown");
  const [aide, setAide] = useState<AideHealth | null>(null);
  // 道具・考え中の経過秒を動かす時計（実行中だけ1秒ごと。#1158）
  const [now, setNow] = useState(() => Date.now());
  const [pending, setPending] = useState(initialPending);
  // メールから頼む回は、履歴を待たずに送る（届いた履歴は前へ足す）
  const [restoring, setRestoring] = useState(() => snapshot === null && !startMail && (sub === undefined || sub.sessionId !== null));
  const [restoreFailed, setRestoreFailed] = useState(false);
  // 会話の末尾がまだ読めていない。再試行待ちの間は`restoring`も`restoreFailed`も立たないので、控えを止める条件は別に持つ（#1735）
  const [historyMissing, setHistoryMissing] = useState(() => snapshot === null && (sub === undefined || sub.sessionId !== null));
  const [olderState, setOlderState] = useState<"idle" | "loading" | "failed">("idle");
  // 秘書の声かけ（#1546）。値は `key`（nullは出さない）。会話がまだ無いときと、その日に初めて開いたとき（末尾）に出す。
  // メールから頼む回・通知から開いた回・実行中のターンへつなぎ直す回には出さない
  const [greetingKey, setGreetingKey] = useState<number | null>(() => {
    if (isSub || startMail || focusSessionId || resumeFrom) return null;
    const storage = browserStorage();
    const day = jstDayKey(new Date());
    if (!firstOpenToday(storage, userId, day)) return null;
    markGreetedToday(storage, userId, day);
    return 0;
  });
  const [greetingUnavailable, setGreetingUnavailable] = useState(false);
  // 声かけを置く位置: この項目の後ろ（nullは先頭）。会話の読み込みが終わってから決める（undefinedは未定）
  const [greetingAnchor, setGreetingAnchor] = useState<number | null | undefined>(undefined);
  const abortRef = useRef<AbortController | null>(null);
  const turnRef = useRef<string | null>(null);
  // サーバーから受けたイベントの数と、ターンが終わったか（#1000。切れたあと続きから受け直す位置）
  const receivedRef = useRef(0);
  const endedRef = useRef(false);
  // つなぎ直した（#1358）ターンの、時刻をサーバー基準へ直す位置（この数だけ受け直したら補正する）
  const correctionRef = useRef<ActiveTurnInfo | null>(null);
  // つなぎ直し（下で定義）を、先に定義する履歴の読み込み・送信から呼ぶための口
  const attachRef = useRef<(info: ActiveTurnInfo) => void>(() => {});
  // 表示済みの画面で末尾を取り直している問い合わせ（#1367）の中断口
  const checkAbortRef = useRef<AbortController | null>(null);
  // 開いた直後の履歴の読み込みの中断口
  const restoreAbortRef = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  // 会話に重ねた入力欄の高さ（#1308）。末尾が隠れないように同じだけ下を空ける
  const [composerHeight, setComposerHeight] = useState(0);
  // 末尾を見ているか。入力欄・会話欄の高さが変わった後も末尾を保つために、スクロールのたびに覚える（#1334）
  const atBottomRef = useRef(true);
  // 古い分を先頭へ足す前のスクロール位置（足した後も同じ発言が見えるように）
  const prependRef = useRef<{ height: number; top: number } | null>(null);
  const olderBusyRef = useRef(false);
  // 通知などで移る先（#1614）。見つけて移るまで覚える
  const focusRef = useRef<string | null>(focusSessionId ?? null);
  const focusPagesRef = useRef(0);

  const attachments = useImageAttachments();
  const router = useRouter();
  const statusSlot = useHeaderStatusSlot();
  const headerSlot = useHeaderSlot();
  // リンクから開いた本文でアーカイブすると、完了を待たずにここへ戻る。失敗はここでも知らせる（#1218）
  const { notice: mailNotice } = useMailAction();

  // 返信の中のメールのリンク（#1218）は、再読み込みせずに移動する（戻ったとき会話を残すため）
  function openMailLink(event: MouseEvent<HTMLDivElement>) {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const href = (event.target as Element).closest("a[data-mail-link]")?.getAttribute("href");
    if (!href) return;
    event.preventDefault();
    router.push(href);
  }
  const busy = sending || chat.running;
  const sendBlocked = busy || restoring;

  // ウィジェットの「直近の返信」は本流だけ
  const reply = isSub ? null : widgetReply(chat);
  useEffect(() => {
    if (!reply) return;
    const share = () => {
      const handlers = (window as unknown as { webkit?: { messageHandlers?: Record<string, { postMessage: (body: unknown) => Promise<unknown> } | undefined> } }).webkit?.messageHandlers;
      // ウィジェットは補助表示なので、非対応環境や共有失敗は会話を止めない。
      void handlers?.morrowChatWidget?.postMessage(widgetText(reply)).catch(() => {});
    };
    share();
    window.addEventListener("morrow-widget-token", share);
    return () => window.removeEventListener("morrow-widget-token", share);
  }, [reply]);

  useEffect(() => {
    inputRef.current = input;
  }, [input]);

  useEffect(() => {
    turnRef.current = chat.turnId;
  }, [chat.turnId]);

  // 新しい分けた会話（#1749）: ターンが始まったらidを持ち、控えを消し、再読み込みで同じ会話が開くようURLを書き換える
  useEffect(() => {
    if (!isSub || subIdRef.current || !chat.sessionId) return;
    subIdRef.current = chat.sessionId;
    setSubId(chat.sessionId);
    clearSubsessionDraft();
    window.history.replaceState(window.history.state, "", `/chat/sub/${encodeURIComponent(chat.sessionId)}`);
    window.dispatchEvent(new Event(SUBSESSIONS_CHANGED_EVENT));
  }, [isSub, chat.sessionId]);

  // 完了した分けた会話で話し直すと、サーバーが一覧へ戻す。描画中にボタンを合わせる
  if (isSub && done && chat.running) setDone(false);
  useEffect(() => {
    if (isSub && chat.turnId) window.dispatchEvent(new Event(SUBSESSIONS_CHANGED_EVENT));
  }, [isSub, chat.turnId]);

  // 題名は返答の後にサーバーが付け直す（#1783）。生成に時間がかかるので、開いた時と返答の後に間を置いて取り直す
  const titleRef = useRef(subTitle);
  useEffect(() => {
    titleRef.current = subTitle;
  }, [subTitle]);
  useEffect(() => {
    if (!isSub || !subId || busy) return;
    const controller = new AbortController();
    const timers = [0, 15_000, 40_000, 100_000].map((delay) =>
      setTimeout(() => {
        fetch(`/api/hermes/subsessions/${encodeURIComponent(subId)}`, { cache: "no-store", signal: controller.signal })
          .then((response) => (response.ok ? response.json() : null))
          .then((body: { title?: unknown } | null) => {
            if (typeof body?.title !== "string" || body.title === titleRef.current) return;
            titleRef.current = body.title;
            setRenamed(body.title);
            window.dispatchEvent(new Event(SUBSESSIONS_CHANGED_EVENT));
          })
          .catch(() => {});
      }, delay),
    );
    return () => {
      controller.abort();
      timers.forEach(clearTimeout);
    };
  }, [isSub, subId, busy]);

  useEffect(() => {
    // 通知から開いたときの `?session=` は、読み込み直しで再び移らないよう取り除く（#1150）
    if (!focusSessionId) return;
    try {
      const url = new URL(window.location.href);
      url.searchParams.delete("session");
      url.searchParams.delete("at");
      window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
    } catch {
      // URLを書き換えられなくても表示は変わらない
    }
  }, [focusSessionId]);

  useEffect(() => {
    chatRef.current = chat;
  }, [chat]);

  useEffect(() => {
    outgoingRef.current = outgoing;
  }, [outgoing]);

  const applyStatus = useCallback((status: ChatStatus) => {
    setConnection(status.state);
    setAide(status.aide);
  }, []);

  const retryStatus = useCallback(() => {
    setConnection("unknown");
    void fetchStatus().then(applyStatus);
  }, [applyStatus]);

  useEffect(() => {
    if (!chat.running) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [chat.running]);

  useEffect(() => {
    let active = true;
    void fetchStatus().then((status) => {
      if (active) applyStatus(status);
    });
    // 別アプリから戻った・回線が戻ったときは、接続状態を取り直す（#930。裏にいる間に通信が切られて「届きません」のまま残るため）
    const recheck = () => {
      if (document.visibilityState === "hidden") return;
      void fetchStatus().then((status) => {
        if (active) applyStatus(status);
      });
    };
    document.addEventListener("visibilitychange", recheck);
    window.addEventListener("online", recheck);
    // 画面を離れたらターンの接続を閉じる（ブリッジは切断で中断する）
    return () => {
      active = false;
      document.removeEventListener("visibilitychange", recheck);
      window.removeEventListener("online", recheck);
      abortRef.current?.abort();
    };
  }, [applyStatus]);

  // ウェブの読み取りのカードはDBの記録から戻す（#1574）。直近24時間の分だけがある
  const restoreCards = useCallback((entries: TimelinePage["entries"]) => {
    const since = Date.now() - 24 * 60 * 60 * 1000;
    const ids = new Set(entries.flatMap((entry) => (entry.type === "message" && (entry.at ?? 0) > since ? [entry.sessionId] : [])));
    for (const id of [...ids].slice(-5)) {
      void fetch(`/api/hermes/web-tasks?session=${encodeURIComponent(id)}`, { cache: "no-store" })
        .then((res) => (res.ok ? res.json() : null))
        .then((body: { tasks?: { id: string; createdAt: number }[] } | null) => {
          const tasks = body?.tasks ?? [];
          if (tasks.length > 0) setChat((s) => restoreWebTasks(s, tasks));
        })
        .catch(() => {});
    }
  }, []);

  // 開いた直後に会話の末尾を読む（#929・#1614）。通信の揺れで落ちた回はやり直し（#976）、尽きたら読み直しボタンを出す
  const restore = useCallback(
    async (controller: AbortController) => {
      try {
        const url = historyUrl();
        if (!url) return;
        for (let attempt = 0; ; attempt += 1) {
          const result = await fetchTimeline(url, null, controller.signal);
          if (controller.signal.aborted) return;
          if (result.ok) {
            const { page } = result;
            setHistoryMissing(false);
            setChat((s) => {
              // 読み込みを待つ間に送っていた指示から後は、画面にもう出ている
              const sent = s.items.find((item) => item.kind === "user");
              const current = sent?.kind === "user" ? { text: sent.text, at: sent.at ?? Date.now() } : null;
              const waiting = outgoingRef.current;
              const mine = current ?? (waiting ? { text: waiting.text, at: waiting.since } : null);
              const entries = mine ? beforeSent(page.entries, mine.text, mine.at) : page.entries;
              const next = { ...prependTimeline(s, entries, page.next), sessionId: s.sessionId ?? page.currentSessionId };
              chatRef.current = next;
              return next;
            });
            // まだ会話が無ければ声かけを出す
            if (page.entries.length === 0 && !startMail && !isSub) setGreetingKey((key) => key ?? 0);
            restoreCards(page.entries);
            // 前の指示がまだ実行中なら、つなぎ直して状況を出す（#1358）
            const active = activeTurnOf(result.activeTurn);
            if (active) attachRef.current(active);
            return;
          }
          const kind = result.kind ?? (result.status === null ? null : result.status >= 500 ? "server_error" : "failed");
          const delay = shouldRetryRestore(kind) ? nextRestoreDelay(attempt) : null;
          if (delay === null) {
            setRestoreFailed(true);
            return;
          }
          // 再試行を待つあいだは送信を止めない
          setRestoring(false);
          await sleep(delay, controller.signal);
          if (controller.signal.aborted) return;
        }
      } finally {
        if (!controller.signal.aborted) setRestoring(false);
      }
    },
    [restoreCards, startMail, isSub, historyUrl],
  );

  const startRestore = useCallback(() => {
    restoreAbortRef.current?.abort();
    const controller = new AbortController();
    restoreAbortRef.current = controller;
    void restore(controller).finally(() => {
      if (restoreAbortRef.current === controller) restoreAbortRef.current = null;
    });
  }, [restore]);

  const retryRestore = useCallback(() => {
    setRestoreFailed(false);
    setRestoring(!(abortRef.current && !abortRef.current.signal.aborted));
    startRestore();
  }, [startRestore]);

  useEffect(() => {
    // 開いた直後の読み込み。画面の初期表示（読み込み中か）はuseStateの初期値で決めてある
    if (snapshot === null && historyUrl()) startRestore();
    return () => {
      restoreAbortRef.current?.abort();
      restoreAbortRef.current = null;
    };
  }, [snapshot, startRestore, historyUrl]);

  // 届いていないinterruptの再送。開いたとき・回線が戻ったとき・アプリへ戻ったときに試す（#1005）
  useEffect(() => {
    const storage = interruptStorage();
    const again = () => {
      if (document.visibilityState !== "hidden" && listPendingInterrupts(storage).length > 0) startInterruptFlush(storage);
    };
    again();
    document.addEventListener("visibilitychange", again);
    window.addEventListener("online", again);
    return () => {
      document.removeEventListener("visibilitychange", again);
      window.removeEventListener("online", again);
    };
  }, []);

  // 取り直しが尽きたあと、アプリへ戻った・回線が戻ったときにもう一度試す（#976）
  useEffect(() => {
    if (!restoreFailed) return;
    const again = () => {
      if (document.visibilityState !== "hidden") retryRestore();
    };
    document.addEventListener("visibilitychange", again);
    window.addEventListener("online", again);
    return () => {
      document.removeEventListener("visibilitychange", again);
      window.removeEventListener("online", again);
    };
  }, [restoreFailed, retryRestore]);

  // 画面を離れるとき、会話をメモリへ控える（#976。保存はしない）
  useEffect(() => {
    return () => {
      const state = chatRef.current;
      // 実行中のターンはサーバーが続けている。戻ったら続きから受け直せるよう、位置を覚えておく（#1000）
      // turnId はヘッダーで先に受けた値（turnRef）も見る。最初のイベント前に離れても続きを受け直せる（#1005）
      // 分けた会話はいまのidを鍵にする（新しく作った画面は、途中でidが決まる）。idが無いうちは控えない
      // （`new` の鍵に残すと、次に作る分けた会話へ混ざる）
      const key = !isSub ? userId : subIdRef.current ? `${userId}:sub:${subIdRef.current}` : null;
      if (key === null) {
        abortRef.current?.abort();
        return;
      }
      const activeTurnId = state.turnId ?? turnRef.current;
      if ((state.running || abortRef.current !== null) && activeTurnId && !endedRef.current) {
        saveActiveTurn(key, activeTurnId, receivedRef.current);
        saveChatSnapshot(key, state, true);
      } else {
        clearActiveTurn(key);
        saveChatSnapshot(key, state);
        // ターンidを受ける前（送信の準備中）に離れた。下のabortで送信は中断され、サーバーは始める前ならターンを始めない（#1356）。
        // 文が消えないよう控え、戻った画面が入力欄へ戻す（#1376。画像は付け直してもらう）
        const unsentOutgoing = outgoingRef.current;
        if (abortRef.current !== null && inflightRef.current === null && unsentOutgoing && unsentOutgoing.text !== IMAGE_ONLY_TEXT) saveUnsentText(key, unsentOutgoing.text);
      }
      // 順番待ち（#1743）も控える。取り出して送っている途中の分は戻し、届いた可能性があるので自動では送らない
      const inflight = inflightRef.current;
      // 始まる前の発言（入力欄へ戻る分を含む）があるときは、後の順番待ちだけが先に送られないようにする
      saveSendQueue(key, [...(inflight ?? []), ...queueRef.current], heldRef.current || outgoingRef.current !== null);
      // 受信の接続も閉じる（ターンはサーバーが続け、戻った画面が続きから受け直す）。閉じないと離れた画面の受信が残り、
      // 戻った画面の受け直しと合わせて同時接続の上限を埋め、「止める」などの送信が出ていかなくなる（#1357）
      abortRef.current?.abort();
    };
  }, [isSub, userId]);

  // 古い分を足した回は、見ていた発言の位置を保つ
  useLayoutEffect(() => {
    const element = scrollRef.current;
    const before = prependRef.current;
    if (!element || !before) return;
    element.scrollTop = before.top + (element.scrollHeight - before.height);
  }, [chat.items]);

  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    if (prependRef.current) {
      prependRef.current = null;
      return;
    }
    // 読み返している間は、取り直しでは動かさない（送った回・実行中は末尾へ）
    if (!atBottomRef.current && !outgoing && !chat.running) return;
    element.scrollTop = element.scrollHeight;
    atBottomRef.current = true;
  }, [chat.items, chat.running, outgoing, queue.length]);

  // 入力欄の伸び縮み・会話欄の高さの変化（キーボードの開閉）の後も、末尾を見ていたなら末尾のまま保つ（読み返している位置は動かさない）
  const keepLatestVisible = useCallback(() => {
    const element = scrollRef.current;
    if (element && atBottomRef.current) element.scrollTop = element.scrollHeight;
  }, []);

  useEffect(keepLatestVisible, [composerHeight, keepLatestVisible]);

  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const observer = new ResizeObserver(keepLatestVisible);
    observer.observe(element);
    return () => observer.disconnect();
  }, [keepLatestVisible]);

  // 古い分を読み足す（#1614）
  const loadOlder = useCallback(async () => {
    const cursor = chatRef.current.older;
    const url = historyUrl();
    if (!cursor || !url || olderBusyRef.current) return;
    olderBusyRef.current = true;
    setOlderState("loading");
    const result = await fetchTimeline(url, cursor);
    olderBusyRef.current = false;
    if (!result.ok) {
      setOlderState("failed");
      return;
    }
    setOlderState("idle");
    const element = scrollRef.current;
    if (element && result.page.entries.length > 0) prependRef.current = { height: element.scrollHeight, top: element.scrollTop };
    atBottomRef.current = false;
    setChat((s) => {
      const next = prependTimeline(s, result.page.entries, result.page.next);
      chatRef.current = next;
      return next;
    });
  }, [historyUrl]);

  // 通知などで指定された位置へ移る（#1614）。手元に無ければ、数ページまで遡って探す
  useEffect(() => {
    if (focusSessionId) {
      focusRef.current = focusSessionId;
      focusPagesRef.current = 0;
    }
  }, [focusSessionId]);

  useEffect(() => {
    const target = focusRef.current;
    if (!target || restoring || olderState === "loading") return;
    const id = focusItemId(chat.items, target, focusAt ?? null);
    if (id !== null) {
      focusRef.current = null;
      atBottomRef.current = false;
      scrollRef.current?.querySelector(`[data-chat-item="${id}"]`)?.scrollIntoView({ block: "center" });
      return;
    }
    // 発言を指定した回（テーマから）は、古い発言のことがあるので深めに遡る
    if (chat.older && focusPagesRef.current < (focusAt == null ? 5 : 20) && olderState === "idle") {
      focusPagesRef.current += 1;
      // 描画の後で読み足す（効果の中で状態を直接変えない）
      const timer = window.setTimeout(() => void loadOlder(), 0);
      return () => window.clearTimeout(timer);
    }
  }, [chat.items, chat.older, restoring, olderState, loadOlder, focusSessionId, focusAt]);

  // つなぎ直したターン（#1358）の受け直しが追いついた。時刻をサーバー基準へ直し、確認カードをいまの状態へ揃える
  // （溜めの提案は送出時点の内容で、実行・取り下げ済みでも「確認待ち」に見えるため）
  const settleAttached = useCallback((info: ActiveTurnInfo) => {
    if (correctionRef.current !== info) return;
    correctionRef.current = null;
    setChat((s) => correctTurnTimes(s, info, Date.now()));
    void fetch("/api/hermes/proposals", { cache: "no-store" })
      .then((response) => (response.ok ? response.json() : null))
      .then((data: { proposals?: ProposalView[] } | null) => {
        const proposals = data?.proposals ?? [];
        if (proposals.length > 0) setChat((s) => refreshProposals(s, proposals));
      })
      .catch(() => {
        // 取れなければ送出時点の表示のまま（実行はサーバーが状態を見て断る）
      });
  }, []);

  // ターンのイベントを画面へ畳み込む。受けた数を数え、終わりのイベントを見たら印を立てる（#1000）
  const consume = useCallback(async (body: ReadableStream<Uint8Array>) => {
    for await (const event of readSseEvents<RelayEvent>(body, RELAY_EVENT_TYPES)) {
      receivedRef.current += 1;
      if (event.type === "turn") turnRef.current = event.data.turnId;
      if (event.type === "message.complete" || event.type === "error") endedRef.current = true;
      setChat((s) => {
        const next = applyEvent(s, event);
        chatRef.current = next;
        return next;
      });
      const correction = correctionRef.current;
      if (correction && receivedRef.current >= correction.events) settleAttached(correction);
    }
  }, [settleAttached]);

  // 通信が切れたターンの続きを、サーバーが溜めた位置から受け直す（#1000）。終わりまで受けられたらtrue。
  const resume = useCallback(
    async (controller: AbortController): Promise<boolean> => {
      for (let attempt = 0; attempt <= RESUME_DELAYS.length; attempt += 1) {
        await whenReady(controller.signal);
        if (controller.signal.aborted) return false;
        const turnId = turnRef.current;
        if (!turnId) return false;
        try {
          const response = await fetch(`/api/hermes/turns/${encodeURIComponent(turnId)}/events?after=${receivedRef.current}`, {
            cache: "no-store",
            signal: controller.signal,
          });
          // 溜めが無い（再起動・期限切れ）。続きは受けられない
          if (response.status === 404 || response.status === 410) return false;
          if (response.ok && response.body) {
            await consume(response.body);
            if (endedRef.current) return true;
          }
        } catch {
          if (controller.signal.aborted) return false;
        }
        const delay = RESUME_DELAYS[attempt];
        if (delay === undefined) return false;
        await sleep(delay, controller.signal);
      }
      return false;
    },
    [consume],
  );

  // サーバーが続けているターンを、`received` 番目の続きから最後まで受ける（#1000・#1358）。中断用のcontrollerを返す
  const follow = useCallback(
    (turnId: string, received: number): AbortController => {
      const controller = new AbortController();
      abortRef.current = controller;
      receivedRef.current = received;
      turnRef.current = turnId;
      endedRef.current = false;
      void (async () => {
        const finished = await resume(controller);
        if (controller.signal.aborted) {
          // 止めるで受信を閉じた回は、終わりのイベントを受けないのでここで閉じる（画面の離脱・会話の切り替えでは何もしない）
          if (releasedRef.current === controller) {
            correctionRef.current = null;
            setChat((s) => (s.running ? endTurn(s) : s));
            if (abortRef.current === controller) abortRef.current = null;
            setSettled((n) => n + 1);
          }
          return;
        }
        if (!finished) {
          setChat((s) => addNoticeOnce(s, "error", FOLLOW_FAILED));
        }
        correctionRef.current = null;
        setChat((s) => (s.running ? endTurn(s) : s));
        if (abortRef.current === controller) abortRef.current = null;
        setSettled((n) => n + 1);
      })();
      return controller;
    },
    [resume],
  );

  // 開き直した・送れなかった会話で実行中のターンへつなぎ直す（#1358）。溜めを最初から受け直して道具・カードも出す
  const attach = useCallback(
    (info: ActiveTurnInfo) => {
      // すでに何かを受けている（送信中・つなぎ直し中）なら重ねない
      if ((abortRef.current && !abortRef.current.signal.aborted) || chatRef.current.running) return;
      correctionRef.current = info;
      setChat((s) => {
        const now = Date.now();
        const cleared = [FOLLOW_FAILED, RESUME_FAILED, STREAM_LOST].reduce(removeNotice, s);
        const next = attachTurn(cleared, info.turnId, now - info.startedAgoMs, now, info.userText);
        chatRef.current = next;
        return next;
      });
      if (info.events === 0) settleAttached(info);
      follow(info.turnId, 0);
    },
    [follow, settleAttached],
  );

  useEffect(() => {
    attachRef.current = attach;
  }, [attach]);

  // 表示済みの画面の末尾を取り直し（#1367・#1614）、別の端末で進んだ分を足す。実行中のターンがあればつなぎ直す
  const refresh = useCallback(async () => {
    const before = chatRef.current;
    if (before.running || restoreAbortRef.current || (abortRef.current && !abortRef.current.signal.aborted)) return;
    checkAbortRef.current?.abort();
    const controller = new AbortController();
    checkAbortRef.current = controller;
    const url = historyUrl();
    if (!url) return;
    const result = await fetchTimeline(url, null, controller.signal);
    // 確かめられなければ表示はそのまま（次に戻ったときにもう一度確かめる）。問い合わせの間に画面が変わったら重ねない
    if (!result.ok || controller.signal.aborted || chatRef.current !== before) return;
    const { page } = result;
    setChat((s) => {
      const next = { ...mergeLatest(s, page.entries, page.next), sessionId: page.currentSessionId ?? s.sessionId };
      chatRef.current = next;
      return next;
    });
    restoreCards(page.entries);
    const active = activeTurnOf(result.activeTurn);
    // 溜めきれなかった回（userTextがnull）は受け直せない
    if (active && active.userText !== null) attachRef.current(active);
  }, [restoreCards, historyUrl]);

  useEffect(() => {
    const check = () => {
      if (document.visibilityState !== "hidden") void refresh();
    };
    // 画面遷移で戻った控えは、離れた後に始まった・受け直せなかったターンを知らない
    if (snapshot !== null && !resumeFrom) check();
    document.addEventListener("visibilitychange", check);
    window.addEventListener("online", check);
    // 開いている間は30秒ごとにも取り直す（地震の通知カード〔#1703〕が、画面を開いたままでも並びに出るように）。表に出ている間だけ
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void refresh();
    }, 30_000);
    return () => {
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("online", check);
      window.clearInterval(timer);
      checkAbortRef.current?.abort();
    };
  }, [refresh, snapshot, resumeFrom]);

  // 画面を離れている間も実行が続いていたターン（#1000）は、戻ったら続きから受け直す
  useEffect(() => {
    if (!resumeFrom) return;
    clearActiveTurn(memoryKey);
    const controller = follow(resumeFrom.turnId, resumeFrom.received);
    return () => controller.abort();
  }, [resumeFrom, follow, memoryKey]);

  // 1回のターンを送って最後まで受ける
  const runTurn = useCallback(async (payload: TurnPayload) => {
    const { text, images: sentImages, issueImages, mail, queued, spokenAt } = payload;
    setSending(true);
    inflightRef.current = queued;
    const controller = new AbortController();
    abortRef.current = controller;
    let started = false;
    const sendId = newSendId();
    const sentAt = Date.now();
    // 自動で始めるカードは、送った端末だけが扱う（#1846）
    markSentHere(spokenAt);
    // 応答を待たずに自分の発言を出す（#1356）。送れなければ取り下げて入力欄へ戻す
    const imageSrcs = sentImages.map((image) => sentImageSrc(image.data));
    const label = mail ? MAIL_PREPARING_LABEL : SENDING_LABEL;
    setOutgoing((current) => ({ text, imageSrcs, label, since: current?.since ?? Date.now(), mail }));
    // 送れなかった指示を戻す。順番待ちから送った回と、入力欄・順番待ちに次の文がある回・画像つきで添付欄が使用中の回は、
    // 順番待ちの先頭へ戻す（書きかけや、送信中に添付した画像を消さない）
    const restoreInput = () => {
      inflightRef.current = null;
      if (queued || queueRef.current.length > 0 || inputRef.current !== "" || (sentImages.length > 0 && attachments.occupied())) {
        const back = queued ?? [{ id: nextQueueId(), text: text === IMAGE_ONLY_TEXT ? "" : text, images: sentImages, issueImages, mail, spokenAt }];
        updateQueue((current) => [...back, ...current]);
        hold(true);
        return;
      }
      setInput(text === IMAGE_ONLY_TEXT ? "" : text);
      setAttachMail((current) => current ?? mail);
      if (sentImages.length > 0) {
        attachments.restore(sentImages);
        attachments.setToIssue(issueImages);
      }
    };
    // ターンが始まった回。画面の状態を切り替える
    const begin = (turnId: string | null, at: number) => {
      started = true;
      inflightRef.current = null;
      setConnection("ok");
      receivedRef.current = 0;
      endedRef.current = false;
      turnRef.current = turnId;
      setOutgoing(null);
      setChat((s) => startTurn(s, text, at, imageSrcs, mail));
      for (const image of sentImages) URL.revokeObjectURL(image.preview);
    };
    // iOSで別アプリへ移ると通信が切られるが、サーバーはターンを続けている（#1000）。戻ったら続きから受け直す
    const followRest = async () => {
      if (!endedRef.current && !controller.signal.aborted && !(await resume(controller)) && !controller.signal.aborted) {
        setChat((s) => addNotice(s, "error", RESUME_FAILED));
        void fetchStatus().then(applyStatus);
      }
    };
    // 応答の前に「止める」を押した。サーバーはターンを始めずに終えるが、始める瞬間と重なると届くことがある
    const stoppedBeforeStart = () => {
      if (stoppedRef.current !== controller) return;
      restoreInput();
      setChat((s) => addNotice(s, "info", "止めました。指示が届いていた可能性があるので、結果を確かめてから送り直してください。"));
    };
    // 天気について聞くときは現在地を添える（#930。取れなければ送らず、サーバーが自宅の天気で答える）
    const location = mentionsWeather(text) ? await currentLocation() : null;
    try {
      if (queued) {
        // 前の開始から間隔を空ける（サーバーは3秒に1回）
        await sleep(Math.max(0, lastStartRef.current + QUEUE_SEND_INTERVAL_MS - Date.now()), controller.signal);
        controller.signal.throwIfAborted();
      }
      lastStartRef.current = Date.now();
      const response = await fetch("/api/hermes/turns", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text, sendId, spokenAt, ...(sentImages.length > 0 ? { images: sentImages.map((image) => ({ data: image.data })) } : {}), ...(issueImages ? { issueImages: true } : {}), ...(!isSub ? { main: true } : { sub: subIdRef.current ? { id: subIdRef.current } : { title: subDraft?.title ?? text.slice(0, 30), summary: subDraft?.summary ?? undefined } }), ...(mail ? { mailId: mail.id } : {}), ...(location ? { location } : {}) }),
        signal: controller.signal,
      });
      if (!response.ok || !response.body) {
        // 送れなかった指示は入力欄へ戻す（溜めて後で送ることはしない）
        const data = (await response.json().catch(() => null)) as { error?: string; kind?: string; activeTurn?: unknown } | null;
        setOutgoing(null);
        restoreInput();
        const kind = data?.kind;
        const failure = kind && kind !== "invalid" && kind !== "rate_limited" ? describeHermesError(kind as HermesErrorKind) : null;
        if (failure?.connection) setConnection(failure.connection);
        // 同じ案内は積み重ねない（#1358。送るたびに赤字が増えていた）
        setChat((s) => addNoticeOnce(s, "error", data?.error ?? "送れませんでした。もう一度試してください。"));
        // 前の指示がまだ実行中。そのターンへつなぎ直して状況を出す（入力欄の文はそのまま。終わったら送れる）
        const active = kind === "session_busy" ? activeTurnOf(data?.activeTurn) : null;
        if (active) {
          if (abortRef.current === controller) abortRef.current = null;
          attachRef.current(active);
        }
        return;
      }
      // ターンIDはヘッダーで本文より先に届く。最初のイベント前の「止める」でもinterruptを送れる（#1005）
      begin(readTurnIdHeader(response.headers), Date.now());
      try {
        await consume(response.body);
      } catch {
        // 通信が切れた。下で続きを受け直す
      }
      await followRest();
    } catch {
      if (!controller.signal.aborted) {
        if (started) {
          // iOSで別アプリへ移ると通信が切られ、実行は途中で止まる（#930）。指示はHermesへ届いて書き込みが済んでいる場合があるので、
          // 入力は戻さない（再送すると二重に実行しうる）。結果を確かめてから送り直してもらう
          setChat((s) => addNotice(s, "error", STREAM_LOST));
          void fetchStatus().then(applyStatus);
        } else {
          // 応答の前に切れた。届いて実行中のことがあるので、確かめてから入力欄へ戻すか決める（#1763）
          setOutgoing((current) => current && { ...current, label: CONFIRMING_LABEL });
          const delivery = await confirmDelivery({
            signal: controller.signal,
            ready: whenReady,
            sleep,
            read: (signal) => fetchReceipt(sendId, signal),
          });
          if (controller.signal.aborted) {
            stoppedBeforeStart();
          } else if (delivery.state === "delivered") {
            begin(delivery.turnId, sentAt);
            if (delivery.turnId) await followRest();
          } else {
            restoreInput();
            if (delivery.state !== "stopped") setConnection("unreachable");
            void fetchStatus().then(applyStatus);
            const reason = delivery.state === "not_sent" ? SEND_FAILED : delivery.state === "stopped" ? SEND_STOPPED : SEND_UNCONFIRMED;
            setChat((s) => addNotice(s, "error", reason));
          }
        }
      } else if (!started) {
        stoppedBeforeStart();
      }
    } finally {
      setOutgoing(null);
      // 断られた後につなぎ直したターン（#1358）は、このturnの後始末で終わらせない
      setChat((s) => (s.running && !s.attached ? endTurn(s) : s));
      inflightRef.current = null;
      setSending(false);
      if (abortRef.current === controller) abortRef.current = null;
      setSettled((n) => n + 1);
    }
  }, [consume, resume, applyStatus, attachments, updateQueue, hold, isSub, subDraft]);

  // 順番待ちの先頭（まとめられる分）を次の発言として送る
  // `pressedAt` は「送る」を手で押した時刻。自動で送る回は、まとめた中の最後の発言の時刻を起点にする（早く鳴らさない。#1846）
  const flushQueue = useCallback((pressedAt?: number) => {
    if (queueRef.current.length === 0 || inflightRef.current || (abortRef.current && !abortRef.current.signal.aborted) || chatRef.current.running) return;
    const { batch, rest } = takeBatch(queueRef.current);
    updateQueue(() => rest);
    hold(false);
    void runTurn({
      text: mergedText(batch),
      images: batch.flatMap((message) => message.images),
      issueImages: batch.some((message) => message.images.length > 0 && message.issueImages),
      mail: batch[0].mail,
      queued: batch,
      spokenAt: pressedAt ?? batch[batch.length - 1].spokenAt,
    });
  }, [runTurn, updateQueue, hold]);

  useEffect(() => {
    if (!canAutoSend({ queued: queue.length, held, busy, restoring, turnEnd: chat.turnEnd })) return;
    const timer = window.setTimeout(() => flushQueue(), 0);
    return () => window.clearTimeout(timer);
  }, [queue.length, held, busy, restoring, chat.turnEnd, settled, flushQueue]);

  // 入力欄の送信・チップ・再送（`override`。画像は持たない）。秘書の処理中と、順番待ちがある間は順番待ちへ入れる（#1743）
  const send = useCallback(
    (override?: string) => {
      const fromComposer = override === undefined;
      const text = (override ?? input).trim();
      const images = fromComposer ? attachments.items : [];
      if ((text === "" && images.length === 0) || restoring || (fromComposer && attachments.busy)) return;
      const issueImages = images.length > 0 && attachments.toIssue;
      const mail = attachMail;
      const receiving = abortRef.current !== null && !abortRef.current.signal.aborted;
      const waiting = busy || receiving || inflightRef.current !== null || queueRef.current.length > 0;
      if (fromComposer) {
        setInput("");
        inputRef.current = "";
        if (images.length > 0) {
          attachments.take();
          attachments.setToIssue(false);
        }
      }
      // この発言が持っていく。応答を待つ間に続けて送っても、同じメールを二度添えない（#1753）
      setAttachMail(null);
      const spokenAt = Date.now();
      if (!waiting) {
        void runTurn({ text: text || IMAGE_ONLY_TEXT, images, issueImages, mail, queued: null, spokenAt });
        return;
      }
      updateQueue((current) => [...current, { id: nextQueueId(), text, images, issueImages, mail, spokenAt }]);
      hold(false);
      atBottomRef.current = true;
      // 止まったまま残っていた順番待ちは、新しい発言と一緒にここで送る
      if (!busy && !receiving) flushQueue();
    },
    [input, restoring, attachments, attachMail, busy, runTurn, updateQueue, hold, flushQueue],
  );

  // 順番待ちの取り消し。文と画像は入力欄へ戻す
  const cancelQueued = useCallback(
    (id: number) => {
      const target = queueRef.current.find((message) => message.id === id);
      if (!target) return;
      // 戻すと上限を超える（または画像の縮小中で枚数が決まらない）ときは、取り消さずに残す（画像を黙って捨てない。#1753）
      if (target.images.length > 0 && (attachments.busy || attachments.items.length + target.images.length > TURN_IMAGE_MAX_COUNT)) {
        attachments.setError(
          attachments.busy
            ? "画像の準備中は取り消せません。少し待ってからもう一度押してください。"
            : `添付中の画像と合わせて${TURN_IMAGE_MAX_COUNT}枚を超えるので取り消せません。添付中の画像を外してからもう一度押してください。`,
        );
        return;
      }
      updateQueue((current) => current.filter((message) => message.id !== id));
      if (target.text) setInput((current) => (current ? `${current}\n${target.text}` : target.text));
      if (target.images.length > 0) {
        // いま添付している画像があるときは、「Issueに貼る」は両方がオンのときだけ残す（意図しない保存をしない）
        const toIssue = target.issueImages && (attachments.items.length === 0 || attachments.toIssue);
        attachments.restore([...attachments.items, ...target.images]);
        attachments.setToIssue(toIssue);
      }
      if (target.mail) setAttachMail((current) => current ?? target.mail);
    },
    [attachments, updateQueue],
  );

  const stop = useCallback(async () => {
    // 止めた後は、順番待ちを自動で送らない（#1743）
    hold(true);
    const controller = abortRef.current;
    const turnId = turnRef.current;
    if (!turnId) {
      // ターンの開始前（レスポンス前）。接続を閉じる。サーバーは始める前ならターンを始めず（#1356）、始まっていれば止める（#1005）
      stoppedRef.current = controller;
      controller?.abort();
      return;
    }
    // interruptは控えてから送り、届くまで再送する（#1005）。すぐに届かないときは、画面の受信の接続を閉じて
    // 送り道を空ける（HTTP/1.1の同時接続の上限。#1357）。サーバーは受信と無関係にターンを続けるので、止めるのはinterruptだけ
    const storage = interruptStorage();
    addPendingInterrupt(storage, turnId);
    const { delivered, released } = await deliverInterrupts({
      storage,
      send: sendInterrupt,
      releaseStream: () => {
        if (abortRef.current === controller) {
          releasedRef.current = controller;
          controller?.abort();
        }
      },
    });
    if (!delivered) {
      setChat((s) => addNoticeOnce(s, "error", INTERRUPT_UNDELIVERED));
      startInterruptFlush(storage);
      return;
    }
    // 届いた。先の「届いていません」は残さない。受信を閉じた回は終わりのイベントを受けないので、ここで知らせる
    setChat((s) => {
      const cleared = removeNotice(s, INTERRUPT_UNDELIVERED);
      return released ? addNoticeOnce(cleared, "info", "止めました。") : cleared;
    });
    // 止まったあとは、応答が来なくても接続を閉じる
    window.setTimeout(() => {
      if (abortRef.current === controller) {
        releasedRef.current = controller;
        controller?.abort();
      }
    }, 8000);
  }, [hold]);

  // メールから頼む回（#1284）: 画面で書いた頼みごとを自動で送り、URLの `?mail=` を外す（読み込み直しで再び添えない）
  useEffect(() => {
    if (!startMail) return;
    try {
      const url = new URL(window.location.href);
      url.searchParams.delete("mail");
      window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
    } catch {
      // URLを書き換えられなくても表示は変わらない
    }
    // 控えは取り出した時点で消えるので、送るのは1回だけ（開発時の効果の二重実行でも二重に送らない）
    const timer = window.setTimeout(() => {
      const draft = takeMailChatDraft(startMail.id);
      if (!draft) return;
      // 前の指示を実行中なら送れないので、入力欄へ置く
      if (chatRef.current.running) {
        setOutgoing(null);
        setInput(draft);
      } else send(draft);
    }, 0);
    return () => window.clearTimeout(timer);
    // 開いた時点の1回だけ（sendの作り直しで再び送らない）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startMail]);

  // 確認カードを押した直後: 控えの発言を最初の指示として送る
  useEffect(() => {
    if (!isSub || sub.sessionId !== null) return;
    const timer = window.setTimeout(() => {
      const draft = peekSubsessionDraft();
      if (draft) send(draft.text || `「${draft.title}」の話を進めたい`);
      // 控えが無い（再読み込みなど）ときは本流へ戻る
      else if (!subIdRef.current && chatRef.current.items.length === 0) {
        // 「戻る」でこの画面が復元されたときは、URLは実際の会話を指しているので読み直す
        const path = window.location.pathname;
        if (path.startsWith("/chat/sub/") && path !== "/chat/sub/new") window.location.replace(path);
        else router.replace("/chat");
      }
    }, 0);
    return () => window.clearTimeout(timer);
    // 開いた時点の1回だけ
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const onProposalChange = useCallback((proposal: ProposalView) => setChat((s) => updateProposal(s, proposal)), []);
  const onRetry = useCallback(
    (retry: { text: string; risky: boolean }) => {
      // 書き込みが走った可能性がある回は自動で送らず、入力欄へ戻して確かめてから送ってもらう（#930）
      if (retry.risky) setInput(retry.text);
      else send(retry.text);
    },
    [send],
  );
  // 会話を分ける（#1749）。直前の発言を控えて移る。本流のカードは閉じる
  const startSubsession = useCallback(
    (itemId: number, request: SubsessionCardRequest) => {
      saveSubsessionDraft({ ...request, text: userTextBefore(chatRef.current, itemId) });
      setChat((s) => {
        const next = removeItem(s, itemId);
        chatRef.current = next;
        return next;
      });
      router.push("/chat/sub/new");
    },
    [router],
  );
  const dismissSubsession = useCallback((itemId: number) => setChat((s) => removeItem(s, itemId)), []);

  const toggleDone = useCallback(async () => {
    const id = subIdRef.current;
    if (!id) return;
    setDoneFailed(false);
    try {
      const response = await fetch(`/api/hermes/subsessions/${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ done: !done }),
      });
      if (!response.ok) return setDoneFailed(true);
      setDone(!done);
      window.dispatchEvent(new Event(SUBSESSIONS_CHANGED_EVENT));
    } catch {
      setDoneFailed(true);
    }
  }, [done]);

  const onApproval = useCallback((requestId: string, choice: "once" | "deny") => setChat((s) => answerApproval(s, requestId, choice)), []);
  const onClarify = useCallback((requestId: string, answers: Record<string, ClarifyAnswer>) => setChat((s) => answerClarify(s, requestId, answers)), []);

  // 声かけの位置は、会話の読み込みが終わった時点の末尾に決める（その後の発言は声かけの下に続く）。描画中に1回だけ決める
  if (greetingKey !== null && greetingAnchor === undefined && !restoring) setGreetingAnchor(chat.items.at(-1)?.id ?? null);

  // 失敗の通知の「もう一度」は、最後の項目で実行中でないときだけ出す（古い失敗から再送させない）
  const lastItem = chat.items.at(-1);
  const retryItemId = !busy && lastItem?.kind === "notice" && lastItem.retry ? lastItem.id : null;
  const indicator = busyIndicator(chat);
  const aideDown = connection === "ok" && (aide === "unavailable" || aide === "login_required");
  // つなぎ直したターンの確認カード（#1358）は会話の中に出るので、「前の会話から」と二重に出さない
  const inChat = new Set(chat.items.flatMap((item) => (item.kind === "proposal" ? [item.proposal.id] : [])));
  const pendingShown = pending.filter((proposal) => !inChat.has(proposal.id));
  const empty = chat.items.length === 0 && pendingShown.length === 0 && !restoring && !outgoing;
  const breaks = dayBreaks(chat.items);
  const times = timeLabels(chat.items);
  const today = jstDayKey(new Date(now));
  // 声かけ（#1546）の後ろに会話が続いていなければ、チップを出す（会話を始めたら「◯時点」として薄く残す）
  // 返答ごとの「次に頼めそうなこと」（#1548）。送り始めたら消す
  const nextChips = outgoing ? null : nextChipsOf(chat);
  const greetingIndex = greetingAnchor !== null && greetingAnchor !== undefined ? chat.items.findIndex((item) => item.id === greetingAnchor) + 1 : 0;
  const greeting =
    greetingKey !== null && greetingAnchor !== undefined && !greetingUnavailable ? (
      <SecretaryGreeting
        key={greetingKey}
        active={chat.items.length === greetingIndex && !outgoing}
        disabled={sendBlocked}
        onAsk={(text) => send(text)}
        onUnavailable={() => setGreetingUnavailable(true)}
      />
    ) : null;

  return (
    // 会話を取り直している間は、iOSの殻に画面を控えさせない（起動のたびに通るので、前回の控えを空の画面で上書きする。#1730）
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-snapshot-pending={historyMissing ? "" : undefined}>
      {statusSlot &&
        (connection === "ok" || connection === "unknown") &&
        createPortal(
          <span
            role="status"
            className={`inline-flex items-center gap-1 whitespace-nowrap text-[11px] leading-4 ${connection === "ok" ? "text-green-700 dark:text-green-300" : "text-muted"}`}
          >
            <span className={`size-[7px] rounded-full ${connection === "ok" ? "bg-green-500" : "bg-current"}`} aria-hidden="true" />
            {connection === "ok" ? "接続中" : "確認中"}
          </span>,
          statusSlot,
        )}

      {/* ChatGPTサブスクの残り枠（#1444） */}
      {!isSub && <ChatgptQuotaGauge running={busy} />}

      {/* 話のテーマの一覧（#1626） */}
      {showThreads &&
        headerSlot &&
        createPortal(
          <Link href="/threads" aria-label="テーマから見返す" title="テーマから見返す" className={HEADER_ICON_BUTTON}>
            <ListTree className="size-4" aria-hidden="true" />
          </Link>,
          headerSlot,
        )}

      {isSub && (
        <div className="flex items-center gap-2 border-b border-border px-4 py-2 text-sm lg:px-7">
          <Link href="/chat" className="shrink-0 text-accent">
            ‹ チャット
          </Link>
          <h2 className="min-w-0 flex-1 truncate font-semibold" suppressHydrationWarning>
            {subTitle}
          </h2>
          {doneFailed && (
            <span role="alert" className="shrink-0 text-xs text-red-700 dark:text-red-400">
              変更できませんでした
            </span>
          )}
          <button
            type="button"
            disabled={!subId || busy}
            onClick={() => void toggleDone()}
            className="shrink-0 rounded-[10px] border border-border px-3 py-1 text-xs disabled:opacity-60"
          >
            {done ? "一覧に戻す" : "完了"}
          </button>
        </div>
      )}

      {connection !== "ok" && connection !== "unknown" && (
        <div
          className={`flex items-center justify-between gap-2 border-b border-border px-4 py-1.5 text-xs lg:px-7 ${
            connection === "misconfigured"
              ? "bg-red-50 text-red-800 dark:bg-red-950 dark:text-red-300"
              : "bg-amber-50 text-amber-900 dark:bg-amber-950 dark:text-amber-200"
          }`}
        >
          <span role="status">● {FAILURE_TEXT[connection]}</span>
          <button type="button" onClick={retryStatus} className="shrink-0 rounded-md border border-current px-2 py-0.5">
            再試行
          </button>
        </div>
      )}

      {aideDown && aide && <AideAlert health={aide} onHealth={setAide} />}

      <div className="relative flex min-h-0 flex-1 flex-col">
        <div
          ref={scrollRef}
          onClick={openMailLink}
          onScroll={(event) => {
            const element = event.currentTarget;
            atBottomRef.current = element.scrollHeight - element.scrollTop - element.clientHeight < 40;
            if (element.scrollTop < 200 && olderState === "idle" && !focusRef.current) void loadOlder();
          }}
          className="min-h-0 flex-1 overflow-y-auto px-4 pt-4 lg:px-7"
          style={{ paddingBottom: composerHeight + LATEST_GAP, scrollPaddingBottom: composerHeight + LATEST_GAP }}
        >
          <div className="mx-auto flex max-w-[760px] flex-col gap-2.5">
            {chat.older && (
              <button
                type="button"
                disabled={olderState === "loading"}
                onClick={() => void loadOlder()}
                className="flex items-center gap-1.5 self-center rounded-full border border-border px-3 py-1 text-xs text-muted hover:bg-rail-active disabled:opacity-60"
              >
                {olderState === "loading" && <Loader2 className="size-3 animate-spin" aria-hidden="true" />}
                {olderState === "loading" ? "読み込んでいます…" : olderState === "failed" ? "読み込めませんでした。もう一度" : "さらに前を表示"}
              </button>
            )}
            {greetingAnchor === null && greeting}

            {pendingShown.length > 0 && (
              <section className="flex flex-col gap-2" aria-label="前の会話から残っている確認待ち">
                <h2 className="text-xs font-medium text-muted">確認待ち（前の会話から）</h2>
                {pendingShown.map((proposal) => (
                  <ProposalCard
                    key={proposal.id}
                    proposal={proposal}
                    onChange={(next) => setPending((list) => list.map((p) => (p.id === next.id ? next : p)))}
                  />
                ))}
              </section>
            )}

            {!isSub && empty && (greetingKey === null || greetingUnavailable) && (
              <p className="py-10 text-center text-sm text-muted">
                {attachMail
                  ? "このメールについて、質問やタスク・予定の作成を頼めます。"
                  : "予定やタスク、天気、家計のことを秘書に頼めます。"}
              </p>
            )}

            {restoring && <p className="py-2 text-center text-xs text-muted">会話を読み込んでいます…</p>}
            {restoreFailed && (
              <p role="status" className="flex items-center justify-center gap-2 py-2 text-center text-xs text-muted">
                会話を読み込めませんでした。
                <button type="button" onClick={retryRestore} className="rounded-md border border-border bg-background px-2 py-0.5 text-foreground">
                  読み込み直す
                </button>
              </p>
            )}

            {chat.items.map((item) => (
              <Fragment key={item.id}>
                {breaks.has(item.id) && (
                  <p className="flex items-center gap-2 py-1 text-[11px] text-muted before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border">
                    {breaks.get(item.id) === today ? "今日" : dayLabel(breaks.get(item.id) as string)}
                  </p>
                )}
                {times.has(item.id) && (
                  <ChatTimeLabel label={times.get(item.id) as string} side={item.kind === "user" ? "user" : "assistant"} />
                )}
                <div data-chat-item={item.id} className="flex min-w-0 flex-col empty:hidden">
                  <ChatItemView
                    item={item}
                    turnId={chat.turnId}
                    onApproval={onApproval}
                    onClarify={onClarify}
                    onProposalChange={onProposalChange}
                    onRetry={item.id === retryItemId ? onRetry : undefined}
                    now={now}
                    waiting={item.id === indicator?.itemId ? indicator : null}
                    subsession={isSub ? undefined : { disabled: chat.running || sending, onStart: startSubsession, onDismiss: dismissSubsession }}
                  />
                </div>
                {nextChips?.anchorId === item.id && <NextChips chips={nextChips.chips} disabled={sendBlocked} onAsk={(text) => send(text)} />}
                {greetingAnchor === item.id && greeting}
              </Fragment>
            ))}
            {outgoing && (
              <PendingSend
                text={outgoing.text}
                imageSrcs={outgoing.imageSrcs}
                mail={outgoing.mail}
                label={outgoing.label}
                since={outgoing.since}
              />
            )}
            {indicator && indicator.itemId === null && <ThinkingChip since={indicator.since} now={now} />}
            <QueuedSends messages={queue} busy={busy} onCancel={cancelQueued} onSend={() => flushQueue(Date.now())} />
            {/* 記憶・スキルの確認待ち（#1354） */}
            {!isSub && <ChatReviews running={busy} onLayout={keepLatestVisible} />}
            <MailNotice notice={mailNotice} />
            {attachMail && !outgoing && (
              <p className="flex items-center gap-2 self-end text-xs text-muted">
                <span className="min-w-0 truncate">📧 次の発言にメールを添えます{attachMail.subject ? `: ${attachMail.subject}` : ""}</span>
                <button type="button" onClick={() => setAttachMail(null)} className="shrink-0 rounded-md border border-border px-2 py-0.5 text-foreground">
                  外す
                </button>
              </p>
            )}
          </div>
        </div>

        <ChatComposer
          label="秘書への指示"
          placeholder="秘書に頼みたいことを書く…"
          value={input}
          onChange={setInput}
          attachments={attachments}
          busy={busy}
          restoring={restoring}
          onSend={() => send()}
          onStop={() => void stop()}
          onHeightChange={setComposerHeight}
        />
      </div>
    </div>
  );
}
