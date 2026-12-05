/**
 * ターンのイベントの溜め（#1000。純粋＋プロセス内の置き場）。
 *
 * iOSで別アプリへ移るとブラウザの通信が切られる。以前はそれでブリッジのターンが中断されたが、Morrowのサーバーが
 * ブリッジのストリームをブラウザの接続と無関係に読み切り、イベントをここへ溜める。ブラウザは戻ったとき
 * `GET /api/hermes/turns/<id>/events?after=<受けた数>` で続きから受け直す。
 *
 * プロセス内の記録（PM2で1プロセスという前提。`turn-owners.ts` と同じ）。再起動・期限切れでは続きを返せず、画面は従来の
 * 「途中で止まりました」に落ちる。本文はMorrowのDBに残さない（終了から {@link RETAIN_MS} だけメモリに持つ）。
 */

/** 1ターンに溜めるイベントの上限。超えたら溜めるのをやめる（再購読は `truncated` で断る。生中継は続く）。 */
export const MAX_LOGGED_EVENTS = 5000;
/** ターンが終わってから溜めを持つ時間。 */
export const RETAIN_MS = 10 * 60 * 1000;

export class TurnLog<T> {
  private readonly events: T[] = [];
  private readonly listeners = new Set<(event: T) => void>();
  private readonly doneListeners = new Set<() => void>();
  private ended = false;
  private overflowed = false;

  push(event: T): void {
    if (this.ended) return;
    if (this.events.length < MAX_LOGGED_EVENTS) this.events.push(event);
    else this.overflowed = true;
    for (const listener of [...this.listeners]) listener(event);
  }

  finish(): void {
    if (this.ended) return;
    this.ended = true;
    for (const listener of [...this.doneListeners]) listener();
    this.listeners.clear();
    this.doneListeners.clear();
  }

  /** 画面が購読しているか（#1150。見ていない間に終わった・質問が来たときだけ通知するため）。 */
  get watching(): boolean {
    return this.listeners.size > 0;
  }

  get isEnded(): boolean {
    return this.ended;
  }

  /** 溜めきれず取りこぼした（途中からの再購読はできない）。 */
  get truncated(): boolean {
    return this.overflowed;
  }

  get length(): number {
    return this.events.length;
  }

  /** `after` 番目より後の溜めたイベント。 */
  since(after: number): T[] {
    return this.events.slice(Math.max(0, after));
  }

  /**
   * 溜めた続き（`after` より後）を渡し、そのあと終わるまで新しいイベントを渡す。終わっていれば `onDone` をすぐ呼ぶ。
   * 返り値で購読をやめる（ターンは止めない）。
   */
  subscribe(after: number, onEvent: (event: T) => void, onDone: () => void): () => void {
    for (const event of this.since(after)) onEvent(event);
    if (this.ended) {
      onDone();
      return () => {};
    }
    this.listeners.add(onEvent);
    this.doneListeners.add(onDone);
    return () => {
      this.listeners.delete(onEvent);
      this.doneListeners.delete(onDone);
    };
  }
}

/**
 * 実行中のターンの動き（#1358）。画面が開き直した・送れなかったときに「何をしているか」を出すため、時刻はサーバー基準で持つ。
 * 最後の動きには、溜めに積まない `reasoning.delta`・`tool.progress` も含める（長い思考中を「止まっている」と見せない）。
 */
export class TurnActivity {
  readonly startedAt: number;
  lastActivityAt: number;
  /** 実行中の道具（`tool.start` で置き、`tool.complete` で外す）。 */
  tool: { name: string; startedAt: number } | null = null;

  constructor(now: number = Date.now()) {
    this.startedAt = now;
    this.lastActivityAt = now;
  }

  touch(now: number = Date.now()): void {
    this.lastActivityAt = Math.max(this.lastActivityAt, now);
  }

  toolStarted(name: string, now: number = Date.now()): void {
    this.touch(now);
    this.tool = { name, startedAt: now };
  }

  toolCompleted(now: number = Date.now()): void {
    this.touch(now);
    this.tool = null;
  }
}

/**
 * 画面へ渡す実行中ターンの情報（#1358）。端末の時計とずれないよう、時刻ではなく「何ミリ秒前か」で渡す。
 * `events` はこの時点で溜まっているイベント数（画面は最初から受け直し、ここまで受けたら時刻を補正する）。
 */
export type ActiveTurnInfo = {
  turnId: string;
  startedAgoMs: number;
  lastActivityAgoMs: number;
  tool: { name: string; agoMs: number } | null;
  events: number;
  /**
   * このターンで利用者が送った文（#1372。画面が、履歴にすでに出ているこのターンの分を受け直しと重ねないための目印）。
   * 溜めきれなかった回は受け直せないので null（画面の表示を消さない）。溜めと同じくメモリにだけ持つ。
   */
  userText: string | null;
};

type Entry = { userId: string; log: TurnLog<unknown>; sessionId: string | null; activity: TurnActivity | null; userText: string | null };
const entries = new Map<string, Entry>();

export function registerTurnLog(
  turnId: string,
  userId: string,
  log: TurnLog<unknown>,
  options: { sessionId?: string | null; activity?: TurnActivity | null; userText?: string | null } = {},
): void {
  entries.set(turnId, {
    userId,
    log,
    sessionId: options.sessionId ?? null,
    activity: options.activity ?? null,
    userText: options.userText ?? null,
  });
}

/** その利用者・会話で実行中のターン（#1358）。終わった溜め・他の利用者のもの・会話の分からないものは返さない。 */
export function activeTurnOfSession(userId: string, sessionId: string, now: number = Date.now()): ActiveTurnInfo | null {
  for (const [turnId, entry] of entries) {
    if (entry.userId !== userId || entry.sessionId !== sessionId || entry.log.isEnded || !entry.activity) continue;
    const { activity } = entry;
    return {
      turnId,
      startedAgoMs: Math.max(0, now - activity.startedAt),
      lastActivityAgoMs: Math.max(0, now - activity.lastActivityAt),
      tool: activity.tool ? { name: activity.tool.name, agoMs: Math.max(0, now - activity.tool.startedAt) } : null,
      events: entry.log.length,
      userText: entry.log.truncated ? null : entry.userText,
    };
  }
  return null;
}

/** 終わったターンの溜めを、一定時間あとに捨てる。 */
export function expireTurnLog(turnId: string, afterMs: number = RETAIN_MS): void {
  const timer = setTimeout(() => entries.delete(turnId), afterMs);
  timer.unref?.();
}

/** 持ち主の溜め。他の利用者のもの・無いものは null。 */
export function turnLogOf<T>(turnId: string, userId: string): TurnLog<T> | null {
  const entry = entries.get(turnId);
  return entry && entry.userId === userId ? (entry.log as TurnLog<T>) : null;
}
