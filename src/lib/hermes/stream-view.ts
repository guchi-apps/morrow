import type { ActivityCardRequest } from "../activity/core.ts";
import type { AlarmCardRequest } from "../alarm/core.ts";
import type { SubsessionCardRequest } from "../subsession/core.ts";
import { jstDayKey, jstTimeLabel } from "../day-key.ts";
import type { TimerCardRequest } from "../timer/core.ts";
import type { StopwatchCardRequest } from "../stopwatch/core.ts";
import type { PlacesQuery } from "../places/core.ts";
import { parseClarifyQuestions, type BridgeEvent, type BridgeEventType, type ClarifyAnswer, type ClarifyQuestion, type HermesUsage } from "./contract.ts";
import { stripImageMarkers } from "./image-core.ts";
import { stripAttachments } from "./prompt-attachment.ts";
import type { ProposalView } from "./proposal-core.ts";
import type { TimelineCursor, TimelineEntry, TimelineMail } from "./timeline-core.ts";
import { argLines, hidesFailure, isAutoWriteTool, knownToolKey, resultFailed, resultSummary, toolHint, toolLabel, type ArgLine, type ResultSummary } from "./tool-labels.ts";

/**
 * チャット画面の状態（#794。純粋）。ブリッジのイベント（MorrowのRoute Handlerが中継する）を、画面の並びへ畳み込む。
 * 会話の本文はこの画面のstateにだけ持つ（Morrowのサーバーにも残さない。リロードで消える。過去の表示は #752）。
 */

/** Morrowが中継で足すイベント。ブリッジの `propose` 道具の呼び出しを、保存した確認カードへ置き換えたもの。 */
export type RelayEvent =
  | BridgeEvent
  | { type: "proposal"; data: { proposal: ProposalView } }
  /** 活動記録カード（#1466）の呼び出し。状態はカードが自分で読むので、手掛かりだけを持つ。 */
  | { type: "activity_card"; data: ActivityCardRequest }
  /** アラームカード（#1646）の呼び出し。予約は端末（iOSアプリの殻）が行うので、手掛かりだけを持つ。 */
  | { type: "alarm_card"; data: AlarmCardRequest }
  /** タイマーカード（#1674）の呼び出し。開始は端末（iOSアプリの殻）が行うので、手掛かりだけを持つ。 */
  | { type: "timer_card"; data: TimerCardRequest }
  | { type: "stopwatch_card"; data: StopwatchCardRequest }
  | { type: "places_card"; data: PlacesQuery }
  /** 会話を分けるかの確認カード（#1749）。分けるのは利用者が押したときのMorrow。 */
  | { type: "subsession_card"; data: SubsessionCardRequest }
  /** ウェブの読み取りのカード（#1574）。状態はカードが自分で読むので、idだけを持つ。 */
  | { type: "web_task"; data: { taskId: string } }
  /** Morrowが発言へ添えたもの（受信メールの参照など。#813）を知らせる1行。 */
  | { type: "notice"; data: { text: string } }
  /**
   * 承認・質問に答えた（#1358）。ブリッジは回答をイベントで流さないので、Morrowが回答の成功時に溜めへ積む。
   * 開き直した画面が溜めを最初から受け直しても、答え済みのカードを「確認待ち」に戻さないため。
   */
  | { type: "answered"; data: { requestId: string; choice?: "once" | "deny"; answers?: Record<string, ClarifyAnswer> } }
  /** 画面に出さない動き（思考・道具の途中経過）があった印（#1358。中身は持たない）。「最後の動き」を進めるだけ。 */
  | { type: "activity"; data: Record<string, never> };

export const RELAY_EVENT_TYPES: ReadonlySet<string> = new Set<
  BridgeEventType | "proposal" | "activity_card" | "alarm_card" | "timer_card" | "stopwatch_card" | "places_card" | "subsession_card" | "web_task" | "notice" | "answered" | "activity"
>([
  "turn",
  "message.delta",
  "tool.start",
  "tool.complete",
  "approval",
  "clarify",
  "clarify.closed",
  "message.complete",
  "error",
  "proposal",
  "activity_card",
  "alarm_card",
  "timer_card",
  "stopwatch_card",
  "places_card",
  "subsession_card",
  "web_task",
  "notice",
  "answered",
  "activity",
]);

export type ChatItem =
  | {
      kind: "user";
      id: number;
      text: string;
      /** 添付した画像の枚数（#1157）。 */
      images?: number;
      /**
       * 送った画像の `data:` URL（#1219）。この画面のメモリにだけ持つ（Morrowのサーバー・端末の保存領域には残さない）。
       * 再読み込み・履歴の復元では無いので、枚数（`images`）だけが残る。
       */
      imageSrcs?: string[];
      /** 送った時刻（epochミリ秒。履歴はHermesの時刻）。つなぎ直しで今のターンの発言を見分ける（#1372）。 */
      at?: number | null;
      /** 履歴から戻した発言の裏のセッション（通知の位置へ移るのに使う。#1614）。 */
      sessionId?: string;
      /** この発言に添えたメール（#1614）。 */
      mail?: TimelineMail;
    }
  | { kind: "assistant"; id: number; text: string; done: boolean; restored?: "tool" | "reply"; at?: number | null; sessionId?: string }
  /** 定期実行の結果（#1614）。`text` がnullは実行中、または読めなかった。 */
  | { kind: "schedule"; id: number; sessionId: string; at: number; title: string | null; text: string | null; running: boolean }
  /** 地震の通知（#1703）。モデルを呼ばずMorrowが作るカード。 */
  | { kind: "quake"; id: number; alertId: string; at: number; alertKind: "predicted" | "observed" | "none"; placeLabel: string; intensity: string; epicenter: string | null; magnitude: string | null }
  | {
      kind: "tool";
      id: number;
      name: string;
      label: string;
      /** チップに添える短い手掛かり（検索語・読み込み先のドメイン・知らない道具の名前）。無ければ null。#814 */
      hint: string | null;
      /** unknown: tool.completeを受けないままターンが終わった（中断・切断）。結果は分からない。 */
      status: "running" | "done" | "failed" | "unknown";
      /** 取り消せる書き込み（自動実行）。結果カードで出す。 */
      auto: boolean;
      lines: ArgLine[];
      /** 結果の要約（作成物のリンク・失敗の理由）。結果が届いていない・何も取れないときは null。 */
      result: ResultSummary | null;
      /** 道具を始めた時刻（epochミリ秒。経過秒の表示用。#1158）。復元した控えなど無いときは null。 */
      startedAt?: number | null;
      /** 終わるまでにかかった秒（Hermesの `duration_s`）。届かなければ null。 */
      durationSeconds?: number | null;
    }
  | { kind: "proposal"; id: number; proposal: ProposalView }
  | { kind: "activity_card"; id: number; request: ActivityCardRequest }
  | { kind: "alarm_card"; id: number; request: AlarmCardRequest }
  | { kind: "timer_card"; id: number; request: TimerCardRequest }
  | { kind: "stopwatch_card"; id: number; request: StopwatchCardRequest }
  | { kind: "places_card"; id: number; query: PlacesQuery }
  | { kind: "subsession_card"; id: number; request: SubsessionCardRequest }
  /** 分けた会話を始めた位置の1行のリンク（#1749）。 */
  | { kind: "subsession"; id: number; sessionId: string; at: number; title: string }
  | { kind: "web_task"; id: number; taskId: string }
  | {
      kind: "approval";
      id: number;
      requestId: string;
      command: string | null;
      description: string | null;
      status: "waiting" | "once" | "deny";
    }
  | {
      kind: "clarify";
      id: number;
      /** 回答の宛先（#1150）。古いブリッジ（辞退で返す）から来た質問は null で、質問文だけを出す。 */
      requestId: string | null;
      questions: ClarifyQuestion[];
      /** 質問文（古いブリッジ・形の読めない質問の表示用）。 */
      text: string;
      /** waiting: 回答待ち／answered: 答えた／closed: 期限切れ・ターン終了で答えられない。 */
      status: "waiting" | "answered" | "closed";
      answers?: Record<string, ClarifyAnswer>;
    }
  | {
      kind: "notice";
      id: number;
      tone: "info" | "error";
      text: string;
      /** 失敗したターンの再送（#1158）。`risky` は書き込みが走った可能性がある回で、自動では再送しない。 */
      retry?: { text: string; risky: boolean };
    }
  /** 1ターンのトークン量（#1158。金額は出さない）。 */
  | { kind: "usage"; id: number; text: string };

export type ChatState = {
  items: ChatItem[];
  sessionId: string | null;
  /** 実行中のターン。承認・中断の宛先。 */
  turnId: string | null;
  running: boolean;
  nextId: number;
  /** 最後にイベントが届いた時刻（「考え中 N秒」の起点。#1158）。 */
  activityAt?: number | null;
  /** 実行中のターンを始めた時刻（実行中の表示の「開始から」。#1358）。 */
  turnStartedAt?: number | null;
  /** 最後に何かの動きがあった時刻（画面に出さない思考なども含む。「最後の動き」。#1358）。 */
  signalAt?: number | null;
  /** この画面で送ったのではなく、開き直した・送れなかったときに実行中のターンへつなぎ直した（#1358）。 */
  attached?: boolean;
  /**
   * 最後のターンの終わり方（#1548。返答ごとのチップの判定）。`message.complete` の `status`（Hermesは complete／interrupted／error）と
   * `error` イベントから立てる。切断などで終わった回・実行中は null。新しいターンの開始で消す。
   */
  turnEnd?: "complete" | "interrupted" | "error" | null;
  /** 会話1本（#1614）でこれより前を読み足す位置。nullは最初まで読んだ。 */
  older?: TimelineCursor | null;
};

export const initialChatState: ChatState = { items: [], sessionId: null, turnId: null, running: false, nextId: 1, activityAt: null };

/**
 * 実行中のターンへつなぎ直す（#1358）。サーバーが溜めたイベントを最初から受け直す前に、実行中の印を立てる。
 * 受け直しはこのターンの全部を描くので、画面にすでにある分は先に外す（#1372。`userText` が無ければ何もしない）。
 */
export function attachTurn(
  state: ChatState,
  turnId: string,
  startedAt: number,
  now: number = Date.now(),
  userText: string | null = null,
): ChatState {
  const base = userText === null ? state : rewindToTurnStart(state, userText, startedAt);
  return { ...base, running: true, turnId, attached: true, turnStartedAt: startedAt, activityAt: now, signalAt: now, turnEnd: null };
}

/** 端末・Hermes・Morrowの時計のずれと、開始前後の前後関係の余裕。 */
const TURN_START_TOLERANCE_MS = 60_000;

/** 利用者の発言を、履歴の復元と同じ形（Morrowの注記・画像の目印を落とした文）に揃える。 */
function userTextOf(text: string): string {
  return stripImageMarkers(stripAttachments(text)).text.trim();
}

/**
 * 画面の並びを、実行中のターンの利用者の発言まで巻き戻す（#1372）。Hermesはターンの途中の返答を保存するので、
 * 履歴にはこのターンの分がすでに出ていて、受け直すと本文が重なる。送れなかった案内などの赤い知らせは残す。
 * このターンの発言がまだ無い（保存前・ほかの端末から送った）ときは、発言を足すだけで何も消さない。
 */
function rewindToTurnStart(state: ChatState, userText: string, startedAt: number): ChatState {
  const text = userTextOf(userText);
  const index = lastUserIndex(state);
  const user = state.items[index];
  // 前のターンに同じ文を送っていた場合に、その返答を消さないよう時刻でも確かめる
  const isThisTurn =
    user?.kind === "user" &&
    userTextOf(user.text) === text &&
    (typeof user.at !== "number" || user.at >= startedAt - TURN_START_TOLERANCE_MS);
  if (!isThisTurn) return push(state, (id) => ({ kind: "user", id, text, at: startedAt }));
  const kept = state.items.slice(index + 1).filter((item) => item.kind === "notice" && item.tone === "error");
  return { ...state, items: [...state.items.slice(0, index + 1), ...kept] };
}

/**
 * つなぎ直しで溜めを受け直した後、時刻をサーバー基準へ直す（#1358）。受け直したイベントは届いた瞬間の時刻で数えられ、
 * 「いま始まった」ように見えるため。実行中の道具は最後のものだけ、サーバーの開始時刻へ合わせる。
 */
export function correctTurnTimes(
  state: ChatState,
  info: { startedAgoMs: number; lastActivityAgoMs: number; tool: { agoMs: number } | null },
  now: number = Date.now(),
): ChatState {
  if (!state.running) return state;
  const lastActivity = now - info.lastActivityAgoMs;
  let items = state.items;
  if (info.tool) {
    for (let i = items.length - 1; i >= 0; i -= 1) {
      const item = items[i];
      if (item.kind === "tool" && item.status === "running") {
        items = items.slice();
        items[i] = { ...item, startedAt: now - info.tool.agoMs };
        break;
      }
    }
  }
  // 受け直したイベントは届いた瞬間の時刻で数えられるので、このターンの返信の時刻は開始〜最後の動きの間へ収める（#1704）
  const startedAt = now - info.startedAgoMs;
  const turnFrom = lastUserIndex({ ...state, items }) + 1;
  if (items.slice(turnFrom).some((item) => item.kind === "assistant" && typeof item.at === "number" && item.at > lastActivity)) {
    items = items.map((item, i) =>
      i >= turnFrom && item.kind === "assistant" && typeof item.at === "number" && item.at > lastActivity
        ? { ...item, at: Math.max(startedAt, lastActivity) }
        : item,
    );
  }
  return { ...state, items, turnStartedAt: startedAt, activityAt: lastActivity, signalAt: lastActivity };
}

/** 1つの会話の履歴（#929）を並びへ戻す（「過去の会話」#1614）。発言の文だけで、道具のチップ・結果カードは復元しない。 */
export function restoreFromHistory(
  state: ChatState,
  sessionId: string,
  messages: ReadonlyArray<{ role: "user" | "assistant"; text: string; at?: number | null; tools?: string[] }>,
): ChatState {
  let nextId = state.nextId;
  const items: ChatItem[] = [];
  for (const m of messages) {
    // 利用者の発言は、Morrowが先頭へ足した注記・メール本文を落とした入力部分だけ出す
    const stripped = m.role === "user" ? stripImageMarkers(stripAttachments(m.text)) : { text: m.text, images: 0 };
    const text = stripped.text;
    // 画像は復元しない。「画像 N 枚」とだけ出す（#1157）
    if (text.trim() === "" && stripped.images === 0) continue;
    items.push(
      m.role === "user"
        ? { kind: "user", id: nextId++, text, ...(stripped.images > 0 ? { images: stripped.images } : {}), ...(typeof m.at === "number" ? { at: m.at } : {}) }
        : { kind: "assistant", id: nextId++, text, done: true, restored: m.tools?.length ? "tool" : "reply", ...(typeof m.at === "number" ? { at: m.at } : {}) },
    );
  }
  if (items.length === 0) return { ...state, sessionId };
  return { ...state, sessionId, items: [...items, ...state.items], nextId };
}

/**
 * 履歴を戻したあと、その会話のウェブの読み取りのカードを足す（#1574。すでにあるものは足さない）。
 * 場所は依頼した回の返答の後（依頼より後の最初の発言の手前）。時刻で決められなければ末尾。
 */
export function restoreWebTasks(state: ChatState, tasks: ReadonlyArray<{ id: string; createdAt: number }>): ChatState {
  return tasks.reduce((next, task) => {
    if (next.items.some((item) => item.kind === "web_task" && item.taskId === task.id)) return next;
    const after = next.items.findIndex((item) => item.kind === "user" && typeof item.at === "number" && item.at > task.createdAt);
    const items = next.items.slice();
    items.splice(after < 0 ? items.length : after, 0, { kind: "web_task", id: next.nextId, taskId: task.id });
    return { ...next, items, nextId: next.nextId + 1 };
  }, state);
}

/** 会話1本の履歴の1件を、画面の項目にする。空の発言はnull。 */
function itemOfEntry(entry: TimelineEntry, id: number): ChatItem | null {
  if (entry.type === "quake") {
    const { id: alertId, at, kind, placeLabel, intensity, epicenter, magnitude } = entry;
    return { kind: "quake", id, alertId, at, alertKind: kind, placeLabel, intensity, epicenter, magnitude };
  }
  if (entry.type === "subsession") {
    const { sessionId, at, title } = entry;
    return { kind: "subsession", id, sessionId, at, title };
  }
  if (entry.type === "schedule") {
    const { sessionId, at, title, text, running } = entry;
    return { kind: "schedule", id, sessionId, at, title, text, running };
  }
  const base = { sessionId: entry.sessionId, ...(typeof entry.at === "number" ? { at: entry.at } : {}) };
  if (entry.role === "assistant") return entry.text.trim() === "" ? null : { kind: "assistant", id, text: entry.text, done: true, restored: entry.hasToolCalls ? "tool" : "reply", ...base };
  const { text, images } = stripImageMarkers(stripAttachments(entry.text));
  if (text.trim() === "" && images === 0) return null;
  return { kind: "user", id, text, ...(images > 0 ? { images } : {}), ...(entry.mail ? { mail: entry.mail } : {}), ...base };
}

function itemsOfEntries(entries: readonly TimelineEntry[], firstId: number): { items: ChatItem[]; nextId: number } {
  let nextId = firstId;
  const items: ChatItem[] = [];
  for (const entry of entries) {
    const item = itemOfEntry(entry, nextId);
    if (!item) continue;
    items.push(item);
    nextId += 1;
  }
  return { items, nextId };
}

/** 発言でないカードを二重に出さないための鍵。発言はnull。 */
function cardKeyOfItem(item: ChatItem): string | null {
  if (item.kind === "schedule") return `schedule:${item.sessionId}`;
  if (item.kind === "subsession") return `sub:${item.sessionId}`;
  return item.kind === "quake" ? `quake:${item.alertId}` : null;
}

function cardKeyOfEntry(entry: TimelineEntry): string | null {
  if (entry.type === "schedule") return `schedule:${entry.sessionId}`;
  if (entry.type === "subsession") return `sub:${entry.sessionId}`;
  return entry.type === "quake" ? `quake:${entry.id}` : null;
}

/** 確認カードを閉じる（「このまま話す」・分けた会話へ移った。#1749）。 */
export function removeItem(state: ChatState, id: number): ChatState {
  return { ...state, items: state.items.filter((item) => item.id !== id) };
}

/** その項目の直前の利用者の発言（分けた会話の最初の発言にする。#1749）。無ければ空。 */
export function userTextBefore(state: ChatState, id: number): string {
  const index = state.items.findIndex((item) => item.id === id);
  const found = state.items.slice(0, Math.max(0, index)).findLast((item) => item.kind === "user");
  return found?.kind === "user" ? found.text : "";
}

/** 会話1本の古いページ（#1614）を先頭へ足す。開いた直後の末尾のページにも使う。 */
export function prependTimeline(state: ChatState, entries: readonly TimelineEntry[], older: TimelineCursor | null): ChatState {
  const shown = new Set(state.items.map(cardKeyOfItem).filter((key) => key !== null));
  const fresh = entries.filter((entry) => {
    const key = cardKeyOfEntry(entry);
    return key === null || !shown.has(key);
  });
  const { items, nextId } = itemsOfEntries(fresh, state.nextId);
  return { ...state, items: [...items, ...state.items], nextId, older };
}

/**
 * 末尾のページが届く前に送っていた指示（#1614）から後を外す（画面にもう出ている分を二重にしない）。
 * `text` は送った文、`sentAt` は送った時刻。
 */
export function beforeSent(entries: readonly TimelineEntry[], text: string, sentAt: number): TimelineEntry[] {
  const index = entries.findLastIndex(
    (entry) =>
      entry.type === "message" &&
      entry.role === "user" &&
      userTextOf(entry.text) === userTextOf(text) &&
      (entry.at === null || entry.at >= sentAt - TURN_START_TOLERANCE_MS),
  );
  return index < 0 ? [...entries] : entries.slice(0, index);
}

/**
 * アプリへ戻ったときに、末尾のページの新しい分（別の端末で送った発言・届いた定期実行）だけを足す（#1614）。
 * 手元の道具のチップ・カードは残す。手元の発言がページに1つも無い（離れている間に進みすぎた）ときは取り直した並びにする。
 */
export function mergeLatest(state: ChatState, entries: readonly TimelineEntry[], older: TimelineCursor | null): ChatState {
  if (state.running) return state;
  const users = state.items.filter((item) => item.kind === "user");
  const isKnownUser = (entry: TimelineEntry) =>
    entry.type === "message" &&
    entry.role === "user" &&
    users.some(
      (user) =>
        userTextOf(user.text) === userTextOf(entry.text) &&
        (typeof user.at !== "number" || entry.at === null || Math.abs(user.at - entry.at) <= TURN_START_TOLERANCE_MS),
    );
  const userEntries = entries.filter((entry) => entry.type === "message" && entry.role === "user");
  if (users.length === 0 || (userEntries.length > 0 && !userEntries.some(isKnownUser))) {
    if (entries.length === 0) return state;
    const { items, nextId } = itemsOfEntries(entries, state.nextId);
    return { ...state, items, nextId, older };
  }

  let next = state;
  let lastKnown = -1;
  entries.forEach((entry, index) => {
    if (isKnownUser(entry)) lastKnown = index;
  });
  // 定期実行・地震・分けた会話のリンクは個別に足す・中身を新しくする（地震は推定が震度4以上へ上がると中身が変わる）
  for (const entry of entries) {
    const key = cardKeyOfEntry(entry);
    if (key === null || entry.at === null) continue;
    const found = next.items.findIndex((item) => cardKeyOfItem(item) === key);
    if (found >= 0) {
      next = replaceAt(next, found, itemOfEntry(entry, next.items[found].id) as ChatItem);
      continue;
    }
    const at = entry.at;
    const after = next.items.findIndex((item) => "at" in item && typeof item.at === "number" && item.at > at);
    const items = next.items.slice();
    items.splice(after < 0 ? items.length : after, 0, itemOfEntry(entry, next.nextId) as ChatItem);
    next = { ...next, items, nextId: next.nextId + 1 };
  }
  const tail = entries.slice(lastKnown + 1).filter((entry) => entry.type === "message");
  const firstNewUser = tail.findIndex((entry) => entry.type === "message" && entry.role === "user");
  // 手元が自分の発言で終わっていれば、その返答も足す。それ以外は、知らない発言から後だけ（返答を二重に出さない）
  const lastMessage = next.items.findLast((item) => item.kind === "user" || item.kind === "assistant");
  const from = lastMessage?.kind === "user" && lastKnown >= 0 ? 0 : firstNewUser;
  if (from < 0) return next;
  const { items, nextId } = itemsOfEntries(tail.slice(from), next.nextId);
  return items.length === 0 ? next : { ...next, items: [...next.items, ...items], nextId };
}

/** 日付の区切り（#1614）を入れる位置。項目のid → その日の鍵（日本時間）。時刻の無い項目は直前と同じ日とみなす。 */
export function dayBreaks(items: readonly ChatItem[]): Map<number, string> {
  const breaks = new Map<number, string>();
  let current: string | null = null;
  for (const item of items) {
    const at = "at" in item && typeof item.at === "number" ? item.at : null;
    if (at === null) continue;
    const day = jstDayKey(new Date(at));
    if (day !== current) breaks.set(item.id, day);
    current = day;
  }
  return breaks;
}

/** 時刻を出す区切りの幅（#1704）。同じ5分の枠（12:00〜12:04）の発言には、最初の1つにだけ出す。 */
export const TIME_LABEL_SLOT_MS = 5 * 60_000;

/**
 * 発言の上に出す時刻（#1704）。項目のid → `12:41`（日本時間）。
 * 自分の発言と返信だけに出す。直前の時刻つきの項目と同じ5分の枠・同じ日なら省く（直前だけで決まるので、
 * 古い分を先頭へ読み足しても、すでに出ている発言の時刻は変わらない）。日付が変わった最初の発言には必ず出す。
 * 定期実行のカードはカード自身が日時を出すので、直前の項目として数える。
 */
export function timeLabels(items: readonly ChatItem[]): Map<number, string> {
  const labels = new Map<number, string>();
  let previous: number | null = null;
  for (const item of items) {
    const at = "at" in item && typeof item.at === "number" ? item.at : null;
    if (at === null) continue;
    if (item.kind === "schedule") {
      previous = at;
      continue;
    }
    if (item.kind !== "user" && item.kind !== "assistant") continue;
    const same =
      previous !== null &&
      jstDayKey(new Date(at)) === jstDayKey(new Date(previous)) &&
      Math.floor(at / TIME_LABEL_SLOT_MS) === Math.floor(previous / TIME_LABEL_SLOT_MS);
    if (!same) labels.set(item.id, jstTimeLabel(new Date(at)));
    previous = at;
  }
  return labels;
}

/**
 * 通知などで指定されたセッション（#1614）の、移動先の項目。定期実行はカード、会話はその最後の項目。
 * `at`（テーマの「会話の中で見る」。#1626）があれば、その時刻の発言だけ。
 */
export function focusItemId(items: readonly ChatItem[], sessionId: string, at: number | null = null): number | null {
  if (at !== null) return items.find((item) => item.kind === "user" && item.sessionId === sessionId && item.at === at)?.id ?? null;
  return items.findLast((item) => "sessionId" in item && item.sessionId === sessionId)?.id ?? null;
}

function push(state: ChatState, item: (id: number) => ChatItem): ChatState {
  return { ...state, items: [...state.items, item(state.nextId)], nextId: state.nextId + 1 };
}

function replaceAt(state: ChatState, index: number, item: ChatItem): ChatState {
  const items = state.items.slice();
  items[index] = item;
  return { ...state, items };
}

/**
 * 利用者の指示を送った（接続できたあと）。`images` は枚数か、送った画像の `data:` URL の並び（#1219。画面に出す）。
 */
export function startTurn(
  state: ChatState,
  text: string,
  now: number = Date.now(),
  images: number | readonly string[] = 0,
  mail: TimelineMail | null = null,
): ChatState {
  const srcs = typeof images === "number" ? [] : [...images];
  const count = typeof images === "number" ? images : srcs.length;
  return {
    ...push(state, (id) => ({ kind: "user", id, text, at: now, ...(mail ? { mail } : {}), ...(count > 0 ? { images: count } : {}), ...(srcs.length > 0 ? { imageSrcs: srcs } : {}) })),
    running: true,
    turnId: null,
    activityAt: now,
    turnStartedAt: now,
    signalAt: now,
    attached: false,
    turnEnd: null,
  };
}

/** 送る前の画像（base64のJPEG。#1157で端末が縮めたもの）を、発言に出す `data:` URLにする（#1219）。 */
export function sentImageSrc(base64: string): string {
  return `data:image/jpeg;base64,${base64}`;
}

/** 生成中の吹き出しを閉じる（道具・承認など別の要素が挟まるとき）。 */
function closeAssistant(state: ChatState): ChatState {
  const last = state.items.length - 1;
  const item = state.items[last];
  if (item?.kind === "assistant" && !item.done) return replaceAt(state, last, { ...item, done: true });
  return state;
}

/** ターンが終わった（正常・中断・切断）。実行中の道具・承認待ちを閉じる。 */
export function endTurn(state: ChatState): ChatState {
  const items = state.items.map((item): ChatItem => {
    if (item.kind === "assistant" && !item.done) return { ...item, done: true };
    // 終わったのに「実行中」のまま残さない。結果は分からないので、成功（done）にも失敗にもせず unknown にする
    if (item.kind === "tool" && item.status === "running") return { ...item, status: "unknown" };
    // ターンが終わったら質問にはもう答えられない（Hermesの待ちも終わっている）
    if (item.kind === "clarify" && item.status === "waiting") return { ...item, status: "closed" };
    return item;
  });
  return { ...state, items, running: false, turnId: null, activityAt: null, turnStartedAt: null, signalAt: null, attached: false };
}

export function addNotice(state: ChatState, tone: "info" | "error", text: string): ChatState {
  return push(state, (id) => ({ kind: "notice", id, tone, text }));
}

/** 同じ文面のお知らせを外す（届いた後に「届いていません」を残さない。#1357）。 */
export function removeNotice(state: ChatState, text: string): ChatState {
  const items = state.items.filter((item) => !(item.kind === "notice" && item.text === text));
  return items.length === state.items.length ? state : { ...state, items };
}

/** 同じ文面のお知らせを1つにする（押し直すたびに同じ行を積まない。#1357）。末尾へ出し直す。 */
export function addNoticeOnce(state: ChatState, tone: "info" | "error", text: string): ChatState {
  return addNotice(removeNotice(state, text), tone, text);
}

export function answerApproval(state: ChatState, requestId: string, choice: "once" | "deny"): ChatState {
  const index = state.items.findIndex((item) => item.kind === "approval" && item.requestId === requestId);
  const item = state.items[index];
  if (item?.kind !== "approval") return state;
  return replaceAt(state, index, { ...item, status: choice });
}

/** 選択肢つきの質問に答えた（送れたあと。#1150）。 */
export function answerClarify(state: ChatState, requestId: string, answers: Record<string, ClarifyAnswer>): ChatState {
  const index = state.items.findIndex((item) => item.kind === "clarify" && item.requestId === requestId);
  const item = state.items[index];
  if (item?.kind !== "clarify" || item.status !== "waiting") return state;
  return replaceAt(state, index, { ...item, status: "answered", answers });
}

/** 溜めたイベントから、`requestId` の質問を探す（回答の検証用。#1150）。答えられない（閉じた・無い）なら null。 */
export function clarifyQuestionsOf(events: readonly RelayEvent[], requestId: string): ClarifyQuestion[] | null {
  let found: ClarifyQuestion[] | null = null;
  for (const event of events) {
    if (event.type === "clarify" && event.data.requestId === requestId) {
      const questions = parseClarifyQuestions(event.data.questions);
      found = questions.length > 0 ? questions : null;
    } else if (event.type === "clarify.closed" && event.data.requestId === requestId) {
      found = null;
    }
  }
  return found;
}

export function updateProposal(state: ChatState, proposal: ProposalView): ChatState {
  const index = state.items.findIndex((item) => item.kind === "proposal" && item.proposal.id === proposal.id);
  const item = state.items[index];
  if (item?.kind !== "proposal") return state;
  return replaceAt(state, index, { ...item, proposal });
}

function findRunningTool(state: ChatState, name: string | undefined): number {
  const key = knownToolKey(name);
  for (let i = state.items.length - 1; i >= 0; i -= 1) {
    const item = state.items[i];
    if (item.kind !== "tool" || item.status !== "running") continue;
    if (!name || knownToolKey(item.name) === key) return i;
  }
  return -1;
}

/** `Array.prototype.reduce` に渡しても第3引数（index）を時刻と取り違えないよう、時刻を取る版と分ける。 */
export function applyEvent(state: ChatState, event: RelayEvent): ChatState {
  return applyEventAt(state, event, Date.now());
}

/** 失敗したターンの再送の材料。書き込みが走った・走ったか分からない回は `risky`。 */
export function retryOf(state: ChatState): { text: string; risky: boolean } | null {
  const index = lastUserIndex(state);
  const user = state.items[index];
  if (user?.kind !== "user") return null;
  const after = state.items.slice(index + 1);
  // 画像は送り直せない（端末の添付を持たない）ので、画像つきの回は自動で再送せず入力欄へ戻す（#1157）
  const risky =
    (user.images ?? 0) > 0 ||
    after.some(
    (item) =>
      (item.kind === "tool" && item.auto && item.status !== "failed") ||
      item.kind === "proposal" ||
      (item.kind === "approval" && item.status === "once"),
  );
  return { text: user.text, risky };
}

/** 1ターンのトークン量の1行（入力はキャッシュ込みの総量）。取れなければ null。 */
export function usageText(usage: HermesUsage | undefined): string | null {
  if (!usage) return null;
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.round(v) : 0);
  const input = Math.max(n(usage.prompt), n(usage.input) + n(usage.cache_read) + n(usage.cache_write));
  const output = n(usage.output);
  if (input + output <= 0) return null;
  return `今回の使用量: 入力 ${input.toLocaleString("ja-JP")}、出力 ${output.toLocaleString("ja-JP")} トークン`;
}

export function applyEventAt(state: ChatState, event: RelayEvent, now: number): ChatState {
  // 画面に出さない動き（#1358）は「最後の動き」だけを進め、「考え中 N秒」（最後の表示の変化から）は数え直さない
  if (event.type === "activity") return { ...state, signalAt: now };
  return applyEventInner({ ...state, activityAt: now, signalAt: now }, event, now);
}

function applyEventInner(state: ChatState, event: RelayEvent, now: number): ChatState {
  switch (event.type) {
    case "turn":
      return { ...state, turnId: event.data.turnId, sessionId: event.data.sessionId };

    case "message.delta": {
      const text = event.data.text;
      if (text === "") return state;
      const last = state.items.length - 1;
      const item = state.items[last];
      if (item?.kind === "assistant" && !item.done) return replaceAt(state, last, { ...item, text: item.text + text });
      return push(state, (id) => ({ kind: "assistant", id, text, done: false, at: now }));
    }

    case "tool.start": {
      const name = event.data.name;
      const auto = isAutoWriteTool(name);
      const closed = closeAssistant(state);
      return push(closed, (id) => ({
        kind: "tool",
        id,
        name,
        label: toolLabel(name, event.data.args),
        hint: toolHint(name, event.data.args),
        status: "running",
        auto,
        lines: auto ? argLines(event.data.args, name) : [],
        result: null,
        startedAt: now,
        durationSeconds: null,
      }));
    }

    case "tool.complete": {
      const index = findRunningTool(state, event.data.name);
      const item = state.items[index];
      if (item?.kind !== "tool") return state;
      const failed = resultFailed(event.data.result);
      if (failed && hidesFailure(item.name)) return { ...state, items: state.items.filter((_, i) => i !== index) };
      return replaceAt(state, index, {
        ...item,
        status: failed ? "failed" : "done",
        result: item.auto ? resultSummary(event.data.result, item.name) : null,
        durationSeconds:
          typeof event.data.durationSeconds === "number" && Number.isFinite(event.data.durationSeconds)
            ? event.data.durationSeconds
            : item.startedAt
              ? Math.max(0, (now - item.startedAt) / 1000)
              : null,
      });
    }

    case "proposal": {
      if (state.items.some((item) => item.kind === "proposal" && item.proposal.id === event.data.proposal.id)) return state;
      return push(closeAssistant(state), (id) => ({ kind: "proposal", id, proposal: event.data.proposal }));
    }

    case "web_task": {
      if (state.items.some((item) => item.kind === "web_task" && item.taskId === event.data.taskId)) return state;
      return push(closeAssistant(state), (id) => ({ kind: "web_task", id, taskId: event.data.taskId }));
    }

    case "activity_card": {
      // 同じターンで呼び直されても1枚にする
      if (state.items.slice(lastUserIndex(state) + 1).some((item) => item.kind === "activity_card")) return state;
      return push(closeAssistant(state), (id) => ({ kind: "activity_card", id, request: event.data }));
    }

    case "alarm_card": {
      // 同じターンで同じ時刻を呼び直されても1枚にする（別の時刻なら並べる）
      const same = (item: ChatItem) =>
        item.kind === "alarm_card" && item.request.time === event.data.time && item.request.date === event.data.date && item.request.target === event.data.target && item.request.seconds === event.data.seconds;
      if (state.items.slice(lastUserIndex(state) + 1).some(same)) return state;
      return push(closeAssistant(state), (id) => ({ kind: "alarm_card", id, request: event.data }));
    }

    case "places_card": {
      // 同じ発言で同じ内容の呼び出しが重なっても、カードは1枚にする
      const same = state.items
        .slice(lastUserIndex(state) + 1)
        .some(
          (item) => item.kind === "places_card" && item.query.category === event.data.category && item.query.keyword === event.data.keyword,
        );
      if (same) return state;
      return push(closeAssistant(state), (id) => ({ kind: "places_card", id, query: event.data }));
    }

    case "subsession_card": {
      // 同じターンで呼び直されても1枚にする
      if (state.items.slice(lastUserIndex(state) + 1).some((item) => item.kind === "subsession_card")) return state;
      return push(closeAssistant(state), (id) => ({ kind: "subsession_card", id, request: event.data }));
    }

    case "timer_card": {
      // 同じターンで同じ秒数を呼び直されても1枚にする（別の秒数なら並べる）
      const same = (item: ChatItem) =>
        item.kind === "timer_card" && item.request.seconds === event.data.seconds && item.request.error === event.data.error;
      if (state.items.slice(lastUserIndex(state) + 1).some(same)) return state;
      return push(closeAssistant(state), (id) => ({ kind: "timer_card", id, request: event.data }));
    }

    case "stopwatch_card": {
      // 同じターンで呼び直されても1枚にする
      if (state.items.slice(lastUserIndex(state) + 1).some((item) => item.kind === "stopwatch_card")) return state;
      return push(closeAssistant(state), (id) => ({ kind: "stopwatch_card", id, request: event.data }));
    }

    case "notice":
      return addNotice(closeAssistant(state), "info", event.data.text);

    case "approval":
      return push(closeAssistant(state), (id) => ({
        kind: "approval",
        id,
        requestId: event.data.requestId,
        command: event.data.command ?? null,
        description: event.data.description ?? null,
        status: "waiting",
      }));

    case "clarify": {
      const data = event.data as { requestId?: unknown; questions?: unknown };
      const questions = parseClarifyQuestions(data.questions);
      const requestId = typeof data.requestId === "string" && data.requestId !== "" && questions.length > 0 ? data.requestId : null;
      return push(closeAssistant(state), (id) => ({
        kind: "clarify",
        id,
        requestId,
        questions: requestId ? questions : [],
        text: clarifyText(data.questions),
        status: requestId ? "waiting" : "closed",
      }));
    }

    case "answered": {
      if (event.data.choice) return answerApproval(state, event.data.requestId, event.data.choice);
      if (event.data.answers) return answerClarify(state, event.data.requestId, event.data.answers);
      return state;
    }

    case "clarify.closed": {
      const index = state.items.findIndex((item) => item.kind === "clarify" && item.requestId === event.data.requestId);
      const item = state.items[index];
      if (item?.kind !== "clarify" || item.status !== "waiting") return state;
      return replaceAt(state, index, { ...item, status: "closed" });
    }

    case "message.complete": {
      let next = state;
      const finalText = event.data.text;
      if (typeof finalText === "string" && finalText !== "") {
        const last = next.items.length - 1;
        const item = next.items[last];
        if (item?.kind === "assistant" && !item.done) {
          // 生成中の吹き出しは、確定した全文で置き換える
          next = replaceAt(next, last, { ...item, text: finalText, done: true });
        } else if (!next.items.slice(lastUserIndex(next) + 1).some((i) => i.kind === "assistant")) {
          // 途中の本文が1つも届かなかった回（まとめて届いた）だけ、全文を1つの吹き出しにする
          next = push(next, (id) => ({ kind: "assistant", id, text: finalText, done: true, at: now }));
        }
      }
      if (event.data.status === "interrupted") next = addNotice(next, "info", "止めました。");
      const usage = usageText(event.data.usage);
      if (usage) next = push(next, (id) => ({ kind: "usage", id, text: usage }));
      return { ...endTurn(next), turnEnd: turnEndOf(event.data.status) };
    }

    case "error": {
      const retry = retryOf(state);
      const noticed = push(state, (id) => ({
        kind: "notice",
        id,
        tone: "error",
        text: event.data.message || "秘書の実行中にエラーが起きました。",
        ...(retry ? { retry } : {}),
      }));
      return { ...endTurn(noticed), turnEnd: "error" };
    }

    default:
      return state;
  }
}

/** `message.complete` の `status`。無い（古いブリッジ）回は完了として読む。知らない値は完了にしない。 */
function turnEndOf(status: string | undefined): "complete" | "interrupted" | "error" {
  if (status === undefined || status === null || status === "" || status === "complete" || status === "completed") return "complete";
  return status === "interrupted" ? "interrupted" : "error";
}

/** ツール開始や中断でも吹き出しは閉じるため、復元済みの履歴と正常終了したターンの返信だけを共有する。 */
export function widgetReply(state: ChatState): string | null {
  if (state.running) return null;
  for (let i = state.items.length - 1; i >= 0; i--) {
    const item = state.items[i];
    if (item.kind === "user" || item.kind === "tool") break;
    if (item.kind === "assistant") {
      // 履歴にはツールを呼び出す前の途中経過も含まれる。
      const complete = item.restored ? item.restored === "reply" : state.turnEnd === "complete";
      return complete && item.done && item.text.trim() ? item.text : null;
    }
  }
  return null;
}

function lastUserIndex(state: ChatState): number {
  for (let i = state.items.length - 1; i >= 0; i -= 1) if (state.items[i].kind === "user") return i;
  return -1;
}

/** 選択肢つきの質問は承認ではないので、ふつうの質問文として出す。形が読めなければ定型文。 */
export function clarifyText(questions: unknown): string {
  const texts: string[] = [];
  const visit = (value: unknown) => {
    if (typeof value === "string") texts.push(value);
    else if (Array.isArray(value)) value.forEach(visit);
    else if (typeof value === "object" && value !== null) {
      const record = value as Record<string, unknown>;
      for (const key of ["question", "text", "prompt"]) if (typeof record[key] === "string") return void texts.push(record[key] as string);
    }
  };
  visit(questions);
  return texts.length > 0 ? texts.join("\n") : "秘書が確認したいことがあるようです。続きを送って答えてください。";
}

/**
 * 実行中の印（回る更新マーク）をどこに出すか（#1441）。道具のチップがあればいちばん下のそれ、無ければ「考え中」のチップを足す。
 * 実行中の道具は自分のチップが回るので何も返さない。返答を書いている間・確認や質問への回答待ちの間も出さない。
 * `since` は最後の表示の変化の時刻（分からなければ null）。
 */
export function busyIndicator(state: ChatState): { itemId: number | null; since: number | null } | null {
  if (!state.running) return null;
  if (state.items.some((item) => item.kind === "tool" && item.status === "running")) return null;
  const last = state.items.at(-1);
  if (last?.kind === "approval" && last.status === "waiting") return null;
  if (last?.kind === "clarify" && last.status === "waiting") return null;
  if (last?.kind === "assistant" && !last.done) return null;
  // 自動実行の書き込みは完了すると結果カードになる。失敗・結果不明のチップは印を保つ
  const itemId = last?.kind === "tool" && !last.auto && last.status === "done" ? last.id : null;
  return { itemId, since: state.activityAt ?? null };
}

/**
 * 確認カードをいまの状態へ揃える（#1358。つなぎ直しで受け直した提案は送出時点の内容のため）。
 * カードは中身を自分の状態に持つので、状態が変わったものは新しいidの項目にして描き直させる。
 */
export function refreshProposals(state: ChatState, current: readonly ProposalView[]): ChatState {
  const byId = new Map(current.map((proposal) => [proposal.id, proposal]));
  let nextId = state.nextId;
  let changed = false;
  const items = state.items.map((item): ChatItem => {
    if (item.kind !== "proposal") return item;
    const latest = byId.get(item.proposal.id);
    if (!latest || latest.status === item.proposal.status) return item;
    changed = true;
    return { ...item, id: nextId++, proposal: latest };
  });
  return changed ? { ...state, items, nextId } : state;
}
