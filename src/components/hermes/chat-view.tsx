"use client";

import Link from "next/link";
import { Plus } from "lucide-react";
import { useRouter } from "next/navigation";
import { Fragment, useCallback, useEffect, useRef, useState, type MouseEvent } from "react";
import { createPortal } from "react-dom";

import { HEADER_ICON_BUTTON, useHeaderSlot, useHeaderStatusSlot } from "@/components/chat/header-actions";
import { ChatComposer } from "@/components/hermes/chat-composer";
import { ChatItemView, ThinkingChip } from "@/components/hermes/chat-items";
import { ChatReviews } from "@/components/hermes/chat-reviews";
import { ChatgptQuotaGauge } from "@/components/hermes/chatgpt-quota-gauge";
import { NextChips } from "@/components/hermes/next-chips";
import { SecretaryGreeting } from "@/components/hermes/secretary-greeting";
import { jstDayKey } from "@/lib/day-key";
import { firstOpenToday, markGreetedToday } from "@/lib/hermes/greeting-core";
import { nextChipsOf } from "@/lib/hermes/next-chips-core";
import { useImageAttachments } from "@/components/hermes/image-attach";
import { MAIL_PREPARING_LABEL, PendingSend, SENDING_LABEL } from "@/components/hermes/pending-send";
import { ProposalCard } from "@/components/hermes/proposal-card";
import { MailNotice } from "@/components/mail/mail-notice";
import { useMailAction } from "@/components/mail/use-mail-action";
import { locateOnce } from "@/lib/geolocation";
import { publishChatLink, resetChatLink } from "@/lib/hermes/chat-link";
import { isAideHealth, type AideHealth } from "@/lib/hermes/aide-health";
import { peekMailChatDraft, takeMailChatDraft } from "@/lib/hermes/mail-chat-draft";
import { dateTimeLabel } from "@/lib/hermes/schedule-core";
import { AideAlert } from "./aide-alert";
import { describeHermesError, type ChatConnection } from "@/lib/hermes/errors";
import type { ActiveTurnInfo } from "@/lib/hermes/turn-pump";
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
import {
  browserStorage,
  clearChatSnapshot,
  clearActiveTurn,
  clearSessionId,
  loadChatSnapshot,
  loadSessionId,
  saveActiveTurn,
  saveChatSnapshot,
  saveSessionId,
  saveUnsentText,
  takeUnsentText,
  peekActiveTurn,
} from "@/lib/hermes/session-memory";
import type { ClarifyAnswer } from "@/lib/hermes/contract";
import { readSseEvents } from "@/lib/hermes/sse";
import { IMAGE_ONLY_TEXT } from "@/lib/hermes/image-core";
import { mentionsWeather } from "@/lib/weather/chat-context-core";
import {
  addNotice,
  addNoticeOnce,
  answerApproval,
  attachTurn,
  busyIndicator,
  canRestoreInto,
  correctTurnTimes,
  refreshProposals,
  answerClarify,
  applyEvent,
  endTurn,
  initialChatState,
  RELAY_EVENT_TYPES,
  removeNotice,
  restoreFromHistory,
  restoreWebTasks,
  sentImageSrc,
  startTurn,
  updateProposal,
  type ChatState,
  type RelayEvent,
} from "@/lib/hermes/stream-view";

/**
 * チャット画面（#794）。Hermes Agentへ指示し、返答・道具の実行・確認カードを見る。
 *
 * 会話の本文はMorrowのサーバーに残さない。端末にはセッションidだけを覚え（#929。`session-memory.ts`）、開いたときに
 * Hermesの履歴（#752）から前回の発言を取り直す。「新しい会話」で記憶を消す。
 * 画面を閉じてもターンはMorrowのサーバーで続く（#1000）。見ていない間に終わったら「返答が届きました」を通知し、
 * 押すと `?session=` でその会話を開く（#1150）。確認待ちは保存されているので、開き直せば承認できる。
 * 開き直した会話・送れなかった（実行中で断られた）会話に実行中のターンがあれば、そこへつなぎ直して状況を出す（#1358）。
 * 表示済みの会話も、画面遷移で戻った・アプリへ戻った・回線が戻ったときに実行中のターンを確かめる（#1367）。
 */

type Props = {
  /** 記憶したセッションidを利用者と結ぶ鍵（別の利用者のidを読まない）。 */
  userId: string;
  /** 前の会話から残っている確認待ち（開いた時点でDBにあるもの）。 */
  initialPending: ProposalView[];
  /**
   * 開く会話（#1150。通知「Hermesの返答が届きました」の `/chat?session=<id>`）。サーバーが持ち主を確かめた値だけが渡る。
   * 端末に覚えた会話と違えば差し替えて、その会話の履歴を取り直す。
   */
  openSessionId?: string | null;
  /**
   * メール本文の画面から始める会話（#1284。`/chat?mail=<id>`）。サーバーが持ち主を確かめたメールだけが渡る。
   * 新しい会話として開き、メールの画面で書いた頼みごと（`mail-chat-draft.ts`）があれば自動で送る。最初の発言に `mailId` を付ける。
   */
  startMail?: MailBand | null;
};

/** 「このメールについての会話」帯（#1284）。件名が取れなければnull（リンクだけ出す）。 */
type MailBand = { id: string; subject: string | null; from: string | null };

/** 定期実行（#1363）が始めた会話の帯。設定を消した後は名前がnull。 */
type ScheduleBand = { title: string | null; startedAt: string };
type SessionBands = { mail: MailBand | null; schedule: ScheduleBand | null };

async function fetchSessionBands(sessionId: string, signal: AbortSignal): Promise<SessionBands> {
  try {
    const response = await fetch(`/api/hermes/sessions/${encodeURIComponent(sessionId)}/mail`, { cache: "no-store", signal });
    const data = (await response.json().catch(() => null)) as { mail?: MailBand | null; schedule?: ScheduleBand | null } | null;
    return {
      mail: response.ok && data?.mail && typeof data.mail.id === "string" ? data.mail : null,
      schedule: response.ok && data?.schedule && typeof data.schedule.startedAt === "string" ? data.schedule : null,
    };
  } catch {
    return { mail: null, schedule: null };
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
type Outgoing = { text: string; imageSrcs: string[]; label: string; since: number };

/** 会話の末尾と入力欄の間に空ける隙間（#1334）。 */
const LATEST_GAP = 24;

/** 接続できないときの帯の文。確認中・接続中は見出しの右下に短く出すだけ（#1307）。 */
const FAILURE_TEXT: Record<Exclude<ChatConnection, "unknown" | "ok">, string> = {
  unreachable: "Hermesに届きません（DeskMiniが止まっている可能性があります）",
  hermes_down: "Hermesが応答しません",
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
const STREAM_LOST =
  "アプリを離れるなどで接続が切れ、実行が途中で止まりました。途中まで実行された可能性があるので、結果を確認してから送り直してください。";

/** 画面遷移で戻ったときの控え（#976）。端末に覚えたセッションと同じ会話のときだけ使う。 */
function snapshotFor(userId: string): ChatState | null {
  const snapshot = loadChatSnapshot(userId);
  if (!snapshot) return null;
  return snapshot.sessionId && snapshot.sessionId === loadSessionId(browserStorage(), userId) ? snapshot : null;
}

function interruptStorage(): InterruptStorage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

export function ChatView({ userId, initialPending, openSessionId, startMail }: Props) {
  // 控えがあれば取り直さず即表示する。画面を離れるとこのコンポーネントは捨てられるため、戻るたびの履歴取得を避ける
  const [{ snapshot, resumeFrom }] = useState(() => {
    // メールから始める会話（#1284）は、覚えた会話を開かずに新しい会話にする
    if (startMail) {
      clearSessionId(browserStorage());
      clearChatSnapshot();
      clearActiveTurn();
      return { snapshot: null, resumeFrom: null };
    }
    // 通知から開いた会話を、覚えた会話より先に決める（控えは別の会話のものになるので使われず、履歴を取り直す）
    if (openSessionId && openSessionId !== loadSessionId(browserStorage(), userId)) saveSessionId(browserStorage(), userId, openSessionId);
    const saved = snapshotFor(userId);
    // 実行中のまま離れた会話は、続きを受け直せるときだけ実行中として開く（#1000）。受け直せなければ終わった扱い
    const active = saved?.running ? peekActiveTurn(userId, saved) : null;
    return { snapshot: saved && saved.running && !active ? endTurn(saved) : saved, resumeFrom: active };
  });
  // 送信の準備中に画面を離れて送られなかった指示（#1376）。戻ったら入力欄へ戻して知らせる（メールから始める会話は控えを使わない）
  const [unsent] = useState(() => {
    const text = takeUnsentText(userId);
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
  // 送っている途中の発言（#1356）。メールから始める会話は、控えがあれば開いた最初の描画から出す
  const [outgoing, setOutgoing] = useState<Outgoing | null>(() => {
    const draft = startMail ? peekMailChatDraft(startMail.id) : null;
    return draft ? { text: draft.text, imageSrcs: [], label: MAIL_PREPARING_LABEL, since: Date.now() } : null;
  });
  const outgoingRef = useRef(outgoing);
  // 「止める」で打ち切った送信（新しい会話・画面離脱の中断と区別する）
  const stoppedRef = useRef<AbortController | null>(null);
  // 「止める」が受信の接続を閉じた（#1357）。受け直し（follow）は、これで閉じた回だけ実行中を終える（#1358）
  const releasedRef = useRef<AbortController | null>(null);
  const [connection, setConnection] = useState<ChatConnection>("unknown");
  const [aide, setAide] = useState<AideHealth | null>(null);
  // 道具・考え中の経過秒を動かす時計（実行中だけ1秒ごと。#1158）
  const [now, setNow] = useState(() => Date.now());
  const [pending, setPending] = useState(initialPending);
  const [restoring, setRestoring] = useState(() => snapshot === null && loadSessionId(browserStorage(), userId) !== null);
  const [restoreFailed, setRestoreFailed] = useState(false);
  const [resumed, setResumed] = useState(snapshot !== null);
  // 秘書の声かけ（#1546）。値は作り直しの `key`（nullは出さない）。新しい会話と、その日に初めて開いたとき（前回の会話の末尾）に出す。
  // メールから始めた会話・通知から開いた会話・実行中のターンへつなぎ直す回には出さない
  const [greetingKey, setGreetingKey] = useState<number | null>(() => {
    if (startMail || openSessionId || resumeFrom) return null;
    const storage = browserStorage();
    const day = jstDayKey(new Date());
    if (firstOpenToday(storage, userId, day)) {
      markGreetedToday(storage, userId, day);
      return 0;
    }
    return snapshot === null && loadSessionId(storage, userId) === null ? 0 : null;
  });
  const [greetingUnavailable, setGreetingUnavailable] = useState(false);
  // 声かけを置く位置: この項目の後ろ（nullは先頭）。前回の会話の復元が終わってから決める（undefinedは未定）
  const [greetingAnchor, setGreetingAnchor] = useState<number | null | undefined>(undefined);
  const abortRef = useRef<AbortController | null>(null);
  const turnRef = useRef<string | null>(null);
  // サーバーから受けたイベントの数と、ターンが終わったか（#1000。切れたあと続きから受け直す位置）
  const receivedRef = useRef(0);
  const endedRef = useRef(false);
  // つなぎ直した（#1358）ターンの、時刻をサーバー基準へ直す位置（この数だけ受け直したら補正する）
  const correctionRef = useRef<ActiveTurnInfo | null>(null);
  // つなぎ直し（下で定義）を、先に定義する履歴の復元・送信から呼ぶための口
  const attachRef = useRef<(info: ActiveTurnInfo) => void>(() => {});
  // 表示済みの会話で実行中のターンを確かめている問い合わせ（#1367）の中断口
  const checkAbortRef = useRef<AbortController | null>(null);
  // 前回の会話の復元の中断口。復元中に「新しい会話」を選んだとき、遅れて届いた旧履歴で画面を上書きさせない（#936）
  const restoreAbortRef = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  // 会話に重ねた入力欄の高さ（#1308）。末尾が隠れないように同じだけ下を空ける
  const [composerHeight, setComposerHeight] = useState(0);
  // 末尾を見ているか。入力欄・会話欄の高さが変わった後も末尾を保つために、スクロールのたびに覚える（#1334）
  const atBottomRef = useRef(true);
  // メールについての会話（#1284）。帯の中身と、それがどの会話のものか（"start" はメールから始めてまだidが無い会話）
  const [mailBand, setMailBand] = useState<MailBand | null>(startMail ?? null);
  const mailBandSessionRef = useRef<string | null>(startMail ? "start" : null);
  // 定期実行（#1363）が始めた会話の帯。取得はメールの帯と同じ口
  const [scheduleBand, setScheduleBand] = useState<ScheduleBand | null>(null);
  // 最初の発言に付けるメールID（会話idが付く前だけ使う）
  const startMailIdRef = useRef<string | null>(startMail?.id ?? null);

  const attachments = useImageAttachments();
  const router = useRouter();
  const headerSlot = useHeaderSlot();
  const statusSlot = useHeaderStatusSlot();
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
  // メールに結ばれた会話では、最初の自分の発言にメールの添付カードを載せる（#1346）
  const firstUserId = chat.items.find((item) => item.kind === "user")?.id;
  const busy = sending || chat.running;
  const sendBlocked = busy || restoring;

  useEffect(() => {
    turnRef.current = chat.turnId;
  }, [chat.turnId]);

  useEffect(() => {
    // 通知から開いたときの `?session=` は、読み込み直しで再び差し替えないよう取り除く（#1150）
    if (!openSessionId) return;
    try {
      const url = new URL(window.location.href);
      url.searchParams.delete("session");
      window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
    } catch {
      // URLを書き換えられなくても表示は変わらない
    }
  }, [openSessionId]);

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

  // 前回の会話を取り直す（#929）。通信の揺れで落ちた回はやり直し（#976）、尽きたら読み直しボタンを出す
  const restore = useCallback(
    async (remembered: string, controller: AbortController) => {
      const storage = browserStorage();
      try {
        for (let attempt = 0; ; attempt += 1) {
          let kind: string | null = null;
          try {
            const response = await fetch(`/api/hermes/sessions/${encodeURIComponent(remembered)}/messages`, {
              cache: "no-store",
              signal: controller.signal,
            });
            const data = (await response.json().catch(() => null)) as {
              messages?: { role: "user" | "assistant"; text: string; at?: number | null }[];
              kind?: string;
              activeTurn?: unknown;
            } | null;
            if (controller.signal.aborted) return;
            if (response.ok && Array.isArray(data?.messages)) {
              const messages = data.messages;
              // 再試行を待つ間に送り始めた・別の会話になった画面には、この履歴もターンも混ぜない（#1367）
              if (abortRef.current && !abortRef.current.signal.aborted) {
                // 送信中。送れなければ読み直せるように、ボタンを残す
                setRestoreFailed(true);
                return;
              }
              if (!canRestoreInto(chatRef.current)) return;
              setChat((s) => {
                const next = canRestoreInto(s) ? restoreFromHistory(s, remembered, messages) : s;
                chatRef.current = next;
                return next;
              });
              setResumed(messages.some((m) => m.text.trim() !== ""));
              // ウェブの読み取りのカードはDBの記録から戻す（#1574）
              void fetch(`/api/hermes/web-tasks?session=${encodeURIComponent(remembered)}`, { cache: "no-store" })
                .then((res) => (res.ok ? res.json() : null))
                .then((body: { tasks?: { id: string; createdAt: number }[] } | null) => {
                  const tasks = body?.tasks ?? [];
                  if (tasks.length > 0) setChat((s) => (s.sessionId === remembered ? restoreWebTasks(s, tasks) : s));
                })
                .catch(() => {});
              // この会話で前の指示がまだ実行中なら、つなぎ直して状況を出す（#1358）
              const active = activeTurnOf(data.activeTurn);
              if (active) attachRef.current(active);
              return;
            }
            kind = data?.kind ?? (response.status >= 500 ? "server_error" : "failed");
            if (kind === "no_session") {
              clearSessionId(storage);
              return;
            }
          } catch {
            if (controller.signal.aborted) return;
          }
          const delay = shouldRetryRestore(kind) ? nextRestoreDelay(attempt) : null;
          if (delay === null) {
            setRestoreFailed(true);
            return;
          }
          // 再試行を待つあいだは送信を止めない。新しい会話を始めたら、遅れて届いた履歴は上書きガードで捨てられる
          setRestoring(false);
          await sleep(delay, controller.signal);
          if (controller.signal.aborted) return;
        }
      } finally {
        if (!controller.signal.aborted) setRestoring(false);
      }
    },
    [],
  );

  const startRestore = useCallback(() => {
    const remembered = loadSessionId(browserStorage(), userId);
    restoreAbortRef.current?.abort();
    // 覚えたidが無いときは、読み込み中の表示を初期値の時点で出していない
    if (!remembered) return;
    const controller = new AbortController();
    restoreAbortRef.current = controller;
    void restore(remembered, controller);
  }, [restore, userId]);

  const retryRestore = useCallback(() => {
    // 送信中は読み直さない（送信を止めないし、履歴を混ぜない）
    if (abortRef.current && !abortRef.current.signal.aborted) return;
    setRestoreFailed(false);
    setRestoring(true);
    startRestore();
  }, [startRestore]);

  useEffect(() => {
    // 開いた直後の取り直し。画面の初期表示（読み込み中か）はuseStateの初期値で決めてある
    if (snapshot === null) startRestore();
    return () => {
      restoreAbortRef.current?.abort();
      restoreAbortRef.current = null;
    };
  }, [snapshot, startRestore]);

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
      const activeTurnId = state.turnId ?? turnRef.current;
      if ((state.running || abortRef.current !== null) && activeTurnId && !endedRef.current) {
        saveActiveTurn(userId, activeTurnId, receivedRef.current);
        saveChatSnapshot(userId, state, true);
      } else {
        clearActiveTurn();
        saveChatSnapshot(userId, state);
        // ターンidを受ける前（送信の準備中）に離れた。下のabortで送信は中断され、サーバーは始める前ならターンを始めない（#1356）。
        // 文が消えないよう控え、戻った画面が入力欄へ戻す（#1376。画像は付け直してもらう）
        const unsentOutgoing = outgoingRef.current;
        if (abortRef.current !== null && unsentOutgoing && unsentOutgoing.text !== IMAGE_ONLY_TEXT) saveUnsentText(userId, unsentOutgoing.text);
      }
      // 受信の接続も閉じる（ターンはサーバーが続け、戻った画面が続きから受け直す）。閉じないと離れた画面の受信が残り、
      // 戻った画面の受け直しと合わせて同時接続の上限を埋め、「止める」などの送信が出ていかなくなる（#1357）
      abortRef.current?.abort();
    };
  }, [userId]);

  useEffect(() => {
    if (chat.sessionId) saveSessionId(browserStorage(), userId, chat.sessionId);
  }, [chat.sessionId, userId]);

  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    element.scrollTop = element.scrollHeight;
    atBottomRef.current = true;
  }, [chat.items, chat.running, outgoing]);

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
          }
          return;
        }
        if (!finished) {
          setChat((s) => addNoticeOnce(s, "error", FOLLOW_FAILED));
        }
        correctionRef.current = null;
        setChat((s) => (s.running ? endTurn(s) : s));
        if (abortRef.current === controller) abortRef.current = null;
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

  // 表示済みの会話でターンが実行中なら、つなぎ直す（#1367）。控えから開いた・受け直しを諦めた画面は、履歴を取り直さないため
  const reattach = useCallback(async () => {
    const before = chatRef.current;
    if (!before.sessionId || before.running || (abortRef.current && !abortRef.current.signal.aborted)) return;
    checkAbortRef.current?.abort();
    const controller = new AbortController();
    checkAbortRef.current = controller;
    try {
      const response = await fetch(`/api/hermes/sessions/${encodeURIComponent(before.sessionId)}/messages?active=1`, {
        cache: "no-store",
        signal: controller.signal,
      });
      const data = (await response.json().catch(() => null)) as { activeTurn?: unknown } | null;
      const active = response.ok ? activeTurnOf(data?.activeTurn) : null;
      // 問い合わせの間に画面が変わったら重ねない。溜めきれなかった回（userTextがnull）は受け直せない
      if (!controller.signal.aborted && active && active.userText !== null && chatRef.current === before) attachRef.current(active);
    } catch {
      // 確かめられなければ表示はそのまま（次に戻ったときにもう一度確かめる）
    }
  }, []);

  useEffect(() => {
    const check = () => {
      if (document.visibilityState !== "hidden") void reattach();
    };
    // 画面遷移で戻った控えは、離れた後に始まった・受け直せなかったターンを知らない
    if (snapshot !== null && !resumeFrom) check();
    document.addEventListener("visibilitychange", check);
    window.addEventListener("online", check);
    return () => {
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("online", check);
      checkAbortRef.current?.abort();
    };
  }, [reattach, snapshot, resumeFrom]);

  // 画面を離れている間も実行が続いていたターン（#1000）は、戻ったら続きから受け直す
  useEffect(() => {
    if (!resumeFrom) return;
    clearActiveTurn();
    const controller = follow(resumeFrom.turnId, resumeFrom.received);
    return () => controller.abort();
  }, [resumeFrom, follow]);

  const send = useCallback(async (override?: string) => {
    // 再送（override）は画像を持たない。画像つきの回は入力欄へ戻る（retryOf）
    const sentImages = override === undefined ? attachments.items : [];
    const text = (override ?? input).trim() || (sentImages.length > 0 ? IMAGE_ONLY_TEXT : "");
    if (text === "" || sendBlocked || attachments.busy) return;
    setSending(true);
    setInput("");
    const issueImages = sentImages.length > 0 && attachments.toIssue;
    if (sentImages.length > 0) attachments.take();
    const controller = new AbortController();
    abortRef.current = controller;
    let started = false;
    // 応答を待たずに自分の発言を出す（#1356）。送れなければ取り下げて入力欄へ戻す
    const imageSrcs = sentImages.map((image) => sentImageSrc(image.data));
    const label = !chat.sessionId && startMailIdRef.current ? MAIL_PREPARING_LABEL : SENDING_LABEL;
    setOutgoing((current) => ({ text, imageSrcs, label, since: current?.since ?? Date.now() }));
    const restoreInput = () => {
      setInput(text === IMAGE_ONLY_TEXT ? "" : text);
      if (sentImages.length > 0) attachments.restore(sentImages);
    };
    // 天気について聞くときは現在地を添える（#930。取れなければ送らず、サーバーが自宅の天気で答える）
    const location = mentionsWeather(text) ? await currentLocation() : null;
    try {
      const response = await fetch("/api/hermes/turns", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text, ...(sentImages.length > 0 ? { images: sentImages.map((image) => ({ data: image.data })) } : {}), ...(issueImages ? { issueImages: true } : {}), ...(chat.sessionId ? { sessionId: chat.sessionId } : startMailIdRef.current ? { mailId: startMailIdRef.current } : {}), ...(location ? { location } : {}) }),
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
        if (kind === "no_session") {
          clearSessionId(browserStorage());
          clearChatSnapshot();
          setChat((s) => ({ ...s, sessionId: null }));
        }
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
      started = true;
      setConnection("ok");
      // 新しい会話が始まった。前の会話の取り直し（再試行待ち・失敗の案内）は終える（#1367）
      if (!chat.sessionId) {
        restoreAbortRef.current?.abort();
        restoreAbortRef.current = null;
        setRestoring(false);
        setRestoreFailed(false);
      }
      receivedRef.current = 0;
      endedRef.current = false;
      // ターンIDはヘッダーで本文より先に届く。最初のイベント前の「止める」でもinterruptを送れる（#1005）
      turnRef.current = readTurnIdHeader(response.headers);
      setOutgoing(null);
      setChat((s) => startTurn(s, text, Date.now(), imageSrcs));
      attachments.release(sentImages);
      try {
        await consume(response.body);
      } catch {
        // 通信が切れた。下で続きを受け直す
      }
      // iOSで別アプリへ移ると通信が切られるが、サーバーはターンを続けている（#1000）。戻ったら続きから受け直す
      if (!endedRef.current && !controller.signal.aborted && !(await resume(controller)) && !controller.signal.aborted) {
        setChat((s) => addNotice(s, "error", RESUME_FAILED));
        void fetchStatus().then(applyStatus);
      }
    } catch {
      if (!controller.signal.aborted) {
        if (started) {
          // iOSで別アプリへ移ると通信が切られ、実行は途中で止まる（#930）。指示はHermesへ届いて書き込みが済んでいる場合があるので、
          // 入力は戻さない（再送すると二重に実行しうる）。結果を確かめてから送り直してもらう
          setChat((s) => addNotice(s, "error", STREAM_LOST));
          void fetchStatus().then(applyStatus);
        } else {
          restoreInput();
          setConnection("unreachable");
          setChat((s) => addNotice(s, "error", "Morrowに接続できませんでした。もう一度試してください。"));
        }
      } else if (!started && stoppedRef.current === controller) {
        // 応答の前に「止める」を押した。サーバーはターンを始めずに終えるが、始める瞬間と重なると届くことがある
        restoreInput();
        setChat((s) => addNotice(s, "info", "止めました。指示が届いていた可能性があるので、会話の一覧を確かめてから送り直してください。"));
      }
    } finally {
      setOutgoing(null);
      // 断られた後につなぎ直したターン（#1358）は、このturnの後始末で終わらせない
      setChat((s) => (s.running && !s.attached ? endTurn(s) : s));
      setSending(false);
      if (abortRef.current === controller) abortRef.current = null;
    }
  }, [input, sendBlocked, chat.sessionId, consume, resume, applyStatus, attachments]);

  const stop = useCallback(async () => {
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
  }, []);

  // 会話の切り替えの共通の後始末（新しい会話・過去の会話を開く）。実行中のターンを止め、復元中の取り直しを取り消す
  const resetConversation = useCallback(() => {
    // 実行中のターンは、止める操作と同じく先にinterruptを送る（接続を閉じるだけではサーバーが続ける。#1005）
    const turnId = turnRef.current;
    if (turnId && !endedRef.current) {
      // 届くまで控えて再送する（画面を作り直しても続く）
      const storage = interruptStorage();
      addPendingInterrupt(storage, turnId);
      startInterruptFlush(storage);
    }
    // 中断した受信の口は残さない。残すと、次に開いた会話の実行中ターンへつなぎ直せない（#1367）
    abortRef.current?.abort();
    abortRef.current = null;
    turnRef.current = null;
    correctionRef.current = null;
    checkAbortRef.current?.abort();
    // 復元中なら取り消す（中断された復元は結果を反映しないので、読み込み中の表示もここで閉じる）
    restoreAbortRef.current?.abort();
    restoreAbortRef.current = null;
    setRestoring(false);
    setRestoreFailed(false);
    clearChatSnapshot();
    setResumed(false);
    setOutgoing(null);
    chatRef.current = initialChatState;
    setChat(initialChatState);
    // メールの帯も外す（開き直した会話がメールのものなら、下の取得で出し直す）
    setMailBand(null);
    setScheduleBand(null);
    mailBandSessionRef.current = null;
    startMailIdRef.current = null;
  }, []);

  const newConversation = useCallback(() => {
    resetConversation();
    clearSessionId(browserStorage());
    setGreetingKey((key) => (key ?? 0) + 1);
    setGreetingUnavailable(false);
    setGreetingAnchor(null);
  }, [resetConversation]);

  // 過去の会話を開く（#1156）。覚えるidを差し替えて、既存の履歴の復元で続きから話せる状態にする
  const openConversation = useCallback(
    (sessionId: string) => {
      if (sessionId === chatRef.current.sessionId) {
        void reattach();
        return;
      }
      resetConversation();
      setGreetingKey(null);
      setGreetingAnchor(undefined);
      saveSessionId(browserStorage(), userId, sessionId);
      setRestoring(true);
      startRestore();
    },
    [reattach, resetConversation, startRestore, userId],
  );

  // メールから始めた会話（#1284）: 画面で書いた頼みごとを自動で送り、URLの `?mail=` を外す（読み込み直しで再び新しい会話にしない）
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
      if (draft) void send(draft);
    }, 0);
    return () => window.clearTimeout(timer);
    // 開いた時点の1回だけ（sendの作り直しで再び送らない）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startMail]);

  // 開いている会話が定期実行（#1363）・メールに結ばれていれば帯を出す（#1284）。メールから始めた会話は、idが付いたらその会話のものにする
  useEffect(() => {
    const sessionId = chat.sessionId;
    if (!sessionId || mailBandSessionRef.current === sessionId) return;
    if (mailBandSessionRef.current === "start") {
      mailBandSessionRef.current = sessionId;
      return;
    }
    mailBandSessionRef.current = sessionId;
    const controller = new AbortController();
    void fetchSessionBands(sessionId, controller.signal).then(({ mail, schedule }) => {
      if (controller.signal.aborted || mailBandSessionRef.current !== sessionId) return;
      setMailBand(mail);
      setScheduleBand(schedule);
    });
    return () => controller.abort();
  }, [chat.sessionId]);

  // メニューの会話の履歴（#1228）へ、開いている会話と切り替え方を渡す。一覧は会話が変わった・実行が終わったときに取り直す
  const listKey = `${chat.sessionId ?? ""}:${chat.running ? "run" : "idle"}`;
  useEffect(() => {
    publishChatLink({ currentId: chat.sessionId, busy, refreshKey: listKey, open: openConversation, startNew: newConversation });
  }, [chat.sessionId, busy, listKey, openConversation, newConversation]);
  useEffect(() => resetChatLink, []);

  const onProposalChange = useCallback((proposal: ProposalView) => setChat((s) => updateProposal(s, proposal)), []);
  const onRetry = useCallback(
    (retry: { text: string; risky: boolean }) => {
      // 書き込みが走った可能性がある回は自動で送らず、入力欄へ戻して確かめてから送ってもらう（#930）
      if (retry.risky) setInput(retry.text);
      else void send(retry.text);
    },
    [send],
  );
  const onApproval = useCallback((requestId: string, choice: "once" | "deny") => setChat((s) => answerApproval(s, requestId, choice)), []);
  const onClarify = useCallback((requestId: string, answers: Record<string, ClarifyAnswer>) => setChat((s) => answerClarify(s, requestId, answers)), []);

  // 声かけの位置は、前回の会話の復元が終わった時点の末尾に決める（その後の発言は声かけの下に続く）。描画中に1回だけ決める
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
        onAsk={(text) => void send(text)}
        onUnavailable={() => setGreetingUnavailable(true)}
      />
    ) : null;

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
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

      {/* ChatGPTサブスクの残り枠（#1444）。「新しい会話」の左に並ぶ */}
      <ChatgptQuotaGauge running={busy} />

      {headerSlot &&
        createPortal(
          <button type="button" onClick={newConversation} className={HEADER_ICON_BUTTON} aria-label="新しい会話" title="新しい会話">
            <Plus className="size-4" aria-hidden="true" />
          </button>,
          headerSlot,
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
          }}
          className="min-h-0 flex-1 overflow-y-auto px-4 pt-4 lg:px-7"
          style={{ paddingBottom: composerHeight + LATEST_GAP, scrollPaddingBottom: composerHeight + LATEST_GAP }}
        >
          <div className="mx-auto flex max-w-[760px] flex-col gap-2.5">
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

            {empty && (greetingKey === null || greetingUnavailable) && (
              <p className="py-10 text-center text-sm text-muted">
                {mailBand
                  ? "このメールについて頼みたいことを書いてください。内容の質問、タスク・予定の作成や完了などを頼めます。作ったタスク・予定はメールに紐づきます。"
                  : "秘書に頼みたいことを書いてみましょう。予定やタスクの確認・登録、天気、家計の確認などを頼めます。"}
              </p>
            )}

            {scheduleBand && (
              <p className="flex flex-wrap items-center justify-center gap-x-2 gap-y-1 self-center rounded-xl bg-rail-active px-3 py-1 text-[11px] text-muted">
                <span>
                  ⏰ 定期実行{scheduleBand.title ? `「${scheduleBand.title}」` : ""}・{dateTimeLabel(new Date(scheduleBand.startedAt))}
                </span>
                <Link href="/schedules" className="text-accent underline">
                  設定を開く
                </Link>
              </p>
            )}

            {restoring && <p className="py-2 text-center text-xs text-muted">前回の会話を読み込んでいます…</p>}
            {restoreFailed && (
              <p role="status" className="flex items-center justify-center gap-2 py-2 text-center text-xs text-muted">
                前回の会話を読み込めませんでした。
                <button type="button" onClick={retryRestore} className="rounded-md border border-border bg-background px-2 py-0.5 text-foreground">
                  読み込み直す
                </button>
              </p>
            )}
            {resumed && (
              <p className="self-center rounded-full bg-rail-active px-3 py-0.5 text-[11px] text-muted">前回の会話を再開しました</p>
            )}

            {chat.items.map((item) => (
              <Fragment key={item.id}>
              <ChatItemView
                item={item}
                turnId={chat.turnId}
                onApproval={onApproval}
                onClarify={onClarify}
                onProposalChange={onProposalChange}
                onRetry={item.id === retryItemId ? onRetry : undefined}
                now={now}
                waiting={item.id === indicator?.itemId ? indicator : null}
                mail={item.id === firstUserId ? mailBand : null}
              />
              {nextChips?.anchorId === item.id && <NextChips chips={nextChips.chips} disabled={sendBlocked} onAsk={(text) => void send(text)} />}
              {greetingAnchor === item.id && greeting}
              </Fragment>
            ))}
            {outgoing && (
              <PendingSend
                text={outgoing.text}
                imageSrcs={outgoing.imageSrcs}
                mail={firstUserId === undefined ? mailBand : null}
                label={outgoing.label}
                since={outgoing.since}
              />
            )}
            {indicator && indicator.itemId === null && <ThinkingChip since={indicator.since} now={now} />}
            {/* 記憶・スキルの確認待ち（#1354） */}
            <ChatReviews running={busy} onLayout={keepLatestVisible} />
            <MailNotice notice={mailNotice} />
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
          onSend={() => void send()}
          onStop={() => void stop()}
          onHeightChange={setComposerHeight}
        />
      </div>
    </div>
  );
}
