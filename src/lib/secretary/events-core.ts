import { PUSH_KINDS, isPushKind, type PushKind } from "@/lib/push/kinds";
import { WORK_KIND } from "@/lib/secretary/work-check-core";

/**
 * 秘書の出来事（#1555）の純粋な部分。DBにもネットワークにも触れない（`test/secretary-events.test.ts`）。
 *
 * - 受け口 `POST /api/events` の本文の検証（受けるのは `{ source, type, eventId, occurredAt, ref }` だけ）
 * - 睡眠中かの判定（活動記録の睡眠の開始・終了。12時間を超えたら起きたとみなす）
 * - 起床時のまとめ通知の文面
 *
 * **件名・題名・本文は持たない**（#732）。`ref` の活動の名前は読んでも捨て、種類（`kind`）だけを使う。
 */

/** 送り元ごとの共有トークン名（issue-deckの共有トークン。未設定の送り元は経路ごと401）。 */
export const EVENT_SOURCE_TOKENS = {
  yoteiflow: "YOTEIFLOW_MORROW_EVENTS_TOKEN",
} as const;

export type EventSource = keyof typeof EVENT_SOURCE_TOKENS;

export function isEventSource(value: unknown): value is EventSource {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(EVENT_SOURCE_TOKENS, value);
}

/** 受けてよい出来事の種類。自由な文字列は受けない。 */
export const EVENT_TYPES = ["activity.started", "activity.stopped"] as const;
export type EventType = (typeof EVENT_TYPES)[number];

/** 活動の種類のうち、睡眠を表すもの（YoteiFlowの活動記録の `ref.kind`）。 */
export const SLEEP_KIND = "sleep";

/** 睡眠の開始からこれを超えたら、終了の合図が無くても起きたとみなす。 */
export const SLEEP_MAX_MS = 12 * 60 * 60 * 1000;

const EVENT_ID_PATTERN = /^[A-Za-z0-9._:-]{1,120}$/;
const REF_KIND_PATTERN = /^[a-z][a-z0-9_-]{0,39}$/;
/** 時計のずれの許容。これより先の時刻は受け付けない。 */
const FUTURE_TOLERANCE_MS = 5 * 60 * 1000;

export type ParsedEvent = {
  source: EventSource;
  type: EventType;
  eventId: string;
  occurredAt: Date;
  /** 活動のid（`ref.id`。無ければnull）。 */
  refId: string | null;
  isSleep: boolean;
  /** 仕事の活動か（`ref.kind` が `WORK_KIND`）。DBには持たず、受け口の後処理だけが使う（#1556）。 */
  isWork: boolean;
};

export function parseEventBody(raw: unknown, now: Date): ParsedEvent | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const body = raw as Record<string, unknown>;

  if (!isEventSource(body.source)) return null;
  if (typeof body.type !== "string" || !(EVENT_TYPES as readonly string[]).includes(body.type)) return null;
  if (typeof body.eventId !== "string" || !EVENT_ID_PATTERN.test(body.eventId)) return null;

  if (typeof body.occurredAt !== "string") return null;
  const occurredAt = new Date(body.occurredAt);
  if (Number.isNaN(occurredAt.getTime())) return null;
  if (occurredAt.getTime() > now.getTime() + FUTURE_TOLERANCE_MS) return null;

  let refId: string | null = null;
  let isSleep = false;
  let isWork = false;
  if (body.ref !== undefined && body.ref !== null) {
    if (typeof body.ref !== "object" || Array.isArray(body.ref)) return null;
    const ref = body.ref as Record<string, unknown>;
    // 活動の名前（`name`）は読まない・持たない。種類だけを見る
    if (ref.kind !== undefined) {
      if (typeof ref.kind !== "string" || !REF_KIND_PATTERN.test(ref.kind)) return null;
      isSleep = ref.kind === SLEEP_KIND;
      isWork = ref.kind === WORK_KIND;
    }
    if (ref.id !== undefined && ref.id !== null) {
      if (typeof ref.id !== "string" || !EVENT_ID_PATTERN.test(ref.id)) return null;
      refId = ref.id;
    }
  }

  return { source: body.source, type: body.type as EventType, eventId: body.eventId, occurredAt, refId, isSleep, isWork };
}

/** 重複防止の鍵（利用者ごとに一意）。 */
export function eventDedupeKey(source: EventSource, eventId: string): string {
  return `${source}:${eventId}`;
}

export type ActivityEventRow = { type: string; occurredAt: Date; isSleep: boolean };

/**
 * 睡眠中か。**睡眠でない活動の開始も「起きた」合図として扱う**（終了の合図が来ないまま仕事や移動を始めたとき）。
 * 判定に使うのは、睡眠の開始・睡眠の終了・睡眠でない活動の開始のうち、いちばん新しいもの。
 * それが睡眠の開始で、12時間以内のときだけ睡眠中。
 */
export function isSleeping(events: readonly ActivityEventRow[], now: Date): boolean {
  let latest: ActivityEventRow | null = null;
  for (const event of events) {
    const relevant =
      (event.isSleep && (event.type === "activity.started" || event.type === "activity.stopped")) ||
      (!event.isSleep && event.type === "activity.started");
    if (!relevant) continue;
    if (!latest || event.occurredAt.getTime() > latest.occurredAt.getTime()) latest = event;
  }
  if (!latest || !latest.isSleep || latest.type !== "activity.started") return false;
  const elapsed = now.getTime() - latest.occurredAt.getTime();
  return elapsed >= 0 && elapsed < SLEEP_MAX_MS;
}

/** 睡眠の項目の名前（YoteiFlowの `sleepActivityTitle` の既定）。名前を変えていると判定できない（#1563）。 */
export const SLEEP_TITLE = "睡眠";

/** 開始時刻の一致とみなす幅。 */
const SLEEP_START_TOLERANCE_MS = 10 * 60 * 1000;

/** いまの睡眠の開始（直近の活動の出来事から。睡眠中でなければnull）。 */
export function currentSleepStart(events: readonly ActivityEventRow[], now: Date): Date | null {
  if (!isSleeping(events, now)) return null;
  let latest: Date | null = null;
  for (const event of events) {
    if (!event.isSleep || event.type !== "activity.started") continue;
    if (!latest || event.occurredAt.getTime() > latest.getTime()) latest = event.occurredAt;
  }
  return latest;
}

/**
 * AIDEの `get_activity_status`（記録中の項目）から、睡眠が終わっているかを決める（#1563）。
 * - 記録中が無い → 起きた
 * - 名前が「睡眠」 → まだ睡眠中
 * - 名前が違い、開始が睡眠の開始と離れている → 別の活動を始めた＝起きた
 * - 名前が違うが開始が近い → 名前を変えた睡眠かもしれないので判定できない（12時間の上限に任せる）
 */
export function wakeFromStatus(running: { title: string; startedAt: string } | null, sleepStart: Date): "awake" | "asleep" | "unknown" {
  if (running === null) return "awake";
  if (running.title === SLEEP_TITLE) return "asleep";
  const startedAt = new Date(running.startedAt).getTime();
  if (Number.isNaN(startedAt)) return "unknown";
  return Math.abs(startedAt - sleepStart.getTime()) > SLEEP_START_TOLERANCE_MS ? "awake" : "unknown";
}

const SUMMARY_LABELS: Record<PushKind, (count: number) => string> = {
  "mail-notice": (n) => `メール${n}件`,
  "hermes-approval": (n) => `確認待ち${n}件`,
  "scheduled-push": (n) => `ニュース${n}件`,
  "hermes-reply": (n) => `チャットの返答${n}件`,
  "hermes-skill": (n) => `スキルの確認${n}件`,
  "hermes-memory": (n) => `記憶の確認${n}件`,
  "hermes-schedule": (n) => `定期実行の結果${n}件`,
  "work-apply": (n) => `出張・年休の申請漏れ${n}件`,
  "utility-bill": (n) => `電気・ガスの取込の知らせ${n}件`,
  quake: (n) => `地震の知らせ${n}件`,
};

/** 遷移先。確認待ちがあれば確認待ちの画面、メールだけならメール、それ以外は確認待ち。 */
function summaryUrl(counts: ReadonlyMap<PushKind, number>): string {
  if ((counts.get("hermes-approval") ?? 0) > 0) return "/pending";
  const kinds = [...counts.keys()];
  if (kinds.length === 1 && kinds[0] === "mail-notice") return "/mail";
  if (kinds.length === 1 && kinds[0] === "scheduled-push") return "/topics";
  return "/pending";
}

/** 起床時にまとめて届ける1通。保留が無ければnull。 */
export function composeWakeSummary(counts: ReadonlyMap<PushKind, number>): { title: string; body: string; url: string } | null {
  const parts = PUSH_KINDS.filter((kind) => (counts.get(kind) ?? 0) > 0).map((kind) => SUMMARY_LABELS[kind](counts.get(kind) ?? 0));
  if (parts.length === 0) return null;
  return { title: "寝ている間のお知らせ", body: `寝ている間に${parts.join("と")}がありました。`, url: summaryUrl(counts) };
}

/** 保存された `pushKind` の列から、種類ごとの件数へ。知らない名前は捨てる。 */
export function countByKind(kinds: readonly (string | null)[]): Map<PushKind, number> {
  const counts = new Map<PushKind, number>();
  for (const kind of kinds) {
    if (!isPushKind(kind)) continue;
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
  }
  return counts;
}
