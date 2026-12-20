/**
 * チャットのアラームカード（#1646）のうち、DB・ネットワーク・ブラウザに触れない部分。`test/alarm-card.test.ts` が固定する。
 * クライアントのカードからもimportするので、Prisma・AIDEの呼び出しを持ち込まない。
 *
 * iPhoneの睡眠モード（睡眠スケジュール）の起床時刻を他のアプリから変える公開APIは無いので、iOSアプリの殻が
 * AlarmKit（iOS 26以降）でMorrowのアラームを予約する。Hermesは「◯時に起きる」などの一言に `morrow_propose_action` の
 * `tool: "show_alarm_card"` でカードを呼ぶだけで、予約は利用者がカードのボタンを押したときに端末で行う。
 * **確認待ちの提案ではない**（保存・通知・件数のどれにも入れない）。時刻はどこにも保存しない。
 */

export const ALARM_CARD_TOOL = "show_alarm_card";

/** 殻の口の名前（`ios/Morrow/AlarmProvider.swift` の `handlerName`。`ios/scripts/check-consistency.mjs` が照合する）。 */
export const NATIVE_ALARM_HANDLER = "morrowAlarm";

/** 予約できる先の上限。日付を読み違えた呼び出しで遠い先のアラームを作らない。 */
export const ALARM_MAX_AHEAD_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * WatchのMorrowが止めるまで続く振動として予約できる先（#1756）。スマートアラーム（`WKExtendedRuntimeSession`）は
 * 36時間先までしか予約できない（`ios/MorrowWatch/WatchAlarmStore.swift` と同じ値）。カードの上限は7日のままで、
 * それより先の分は予備の通知だけになり、36時間前を過ぎてからWatchでMorrowを開くと振動として予約される。
 */
export const WATCH_ALARM_MAX_AHEAD_MS = 36 * 60 * 60 * 1000;

const LABEL_LIMIT = 40;
const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** この時刻より前に言う「明日」の朝は、寝る前の発言とみなして当日の朝にする（#1660）。 */
const LATE_NIGHT_END_HOUR = 4;

/**
 * Hermesが添える手掛かり。`time` は日本時間の「HH:mm」、`date` は「YYYY-MM-DD」か、利用者が「明日」と言った回の
 * `"tomorrow"`（省けば次に来るその時刻）。
 * `time` が null は時刻の指定なし（「アラームを見せて」。予約中の一覧だけを出す）、空文字は読めない時刻。
 * `seconds` はApple Watch向けの長さ指定（「2分後」。#1755）で、項目があること自体が長さ指定の印。null は読めない値。
 * `cardId` は長さ指定のカードだけに付き、端末に覚える予約の印の鍵にする（`scheduled.ts`）。
 */
export type AlarmCardRequest = {
  time: string | null;
  date: string | null;
  label: string | null;
  target?: "watch";
  seconds?: number | null;
  cardId?: string;
};

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function readTime(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const match = /^\s*(\d{1,2}):(\d{2})\s*$/.exec(value);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return null;
  return `${String(hour).padStart(2, "0")}:${match[2]}`;
}

function readDate(value: unknown): string | null {
  if (typeof value !== "string") return null;
  if (value.trim() === "tomorrow") return "tomorrow";
  const match = /^\s*(\d{4})-(\d{2})-(\d{2})\s*$/.exec(value);
  if (!match) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return `${match[1]}-${match[2]}-${match[3]}`;
}

/** 長さ指定の秒数（1秒〜予約できる上限の整数）。読めない・範囲外は null で、近い値に丸めない。 */
function readSeconds(value: unknown): number | null {
  const text = typeof value === "number" ? String(value) : typeof value === "string" ? value.trim() : "";
  if (!/^\d+$/.test(text)) return null;
  const seconds = Number(text);
  return seconds >= 1 && seconds * 1000 <= ALARM_MAX_AHEAD_MS ? seconds : null;
}

function readLabel(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const flat = value.replace(/[\u0000-\u001f\u007f\s]+/g, " ").trim();
  return flat === "" ? null : flat.slice(0, LABEL_LIMIT);
}

/**
 * ストリームの `tool.start` がカードの呼び出しなら読む。それ以外（ふつうの提案を含む）は null。
 * 時刻が読めない呼び出しもカードにする（`time` が空のカードは「時刻を読み取れませんでした」と出す）——
 * nullを返すと確認待ちの提案として保存しに行き、知らない道具として断られるだけになるため。
 * 時刻が無い呼び出しは、予約中のアラームの一覧と取り消しだけのカードにする。
 * Apple Watch向けに `seconds` があれば長さ指定にし、`time`・`date` は使わない（#1755）。
 */
export function parseAlarmCardEvent(name: unknown, rawArgs: unknown): AlarmCardRequest | null {
  if (typeof name !== "string" || !/(^|_)morrow_propose_action$/.test(name)) return null;
  const top = asRecord(rawArgs);
  if (!top || top.tool !== ALARM_CARD_TOOL) return null;
  const args = asRecord(top.args) ?? {};
  const hasSeconds = args.seconds !== undefined && args.seconds !== null && !(typeof args.seconds === "string" && args.seconds.trim() === "");
  if (args.target === "watch" && hasSeconds) {
    return { time: null, date: null, label: readLabel(args.label), target: "watch", seconds: readSeconds(args.seconds) };
  }
  const absent = args.time === undefined || args.time === null || (typeof args.time === "string" && args.time.trim() === "");
  return { time: absent ? null : (readTime(args.time) ?? ""), date: readDate(args.date), label: readLabel(args.label), ...(args.target === "watch" ? { target: "watch" as const } : {}) };
}

export type AlarmTarget =
  | { ok: true; at: number; label: string }
  | { ok: false; reason: "no_time" | "no_seconds" | "past" | "too_far" };

/** 日本時間の日付（YYYY-MM-DD）。 */
export function jstDateOf(ms: number): string {
  return new Date(ms + JST_OFFSET_MS).toISOString().slice(0, 10);
}

function jstEpoch(date: string, time: string): number {
  const [year, month, day] = date.split("-").map(Number);
  const [hour, minute] = time.split(":").map(Number);
  return Date.UTC(year, month - 1, day, hour, minute) - JST_OFFSET_MS;
}

/**
 * 「明日」の日付を決める。0時を過ぎて寝る前に言う「明日の朝」は暦の翌日ではなく直近の朝、起きた後に言えば翌日。
 * 端末の時刻を知っているのはこちらなので、Hermesには日付へ直させない（#1660）。
 */
function tomorrowEpoch(time: string, now: number): number {
  const today = jstEpoch(jstDateOf(now), time);
  const lateNight = new Date(now + JST_OFFSET_MS).getUTCHours() < LATE_NIGHT_END_HOUR;
  const morning = Number(time.slice(0, 2)) < 12;
  return lateNight && morning && today > now ? today : today + DAY_MS;
}

/**
 * 鳴らす時刻（エポックミリ秒）を決める。日付が無ければ、今日のその時刻がまだ先なら今日、過ぎていれば明日。
 * 過去・7日より先は断る（日付の読み違いで黙って別の日に作らない）。
 * 長さ指定は `now` から数えるので、予約する回は押した時刻を渡す。
 */
export function resolveAlarmTarget(request: AlarmCardRequest, now: number): AlarmTarget {
  if (request.seconds !== undefined) {
    if (request.seconds === null) return { ok: false, reason: "no_seconds" };
    return { ok: true, at: now + request.seconds * 1000, label: request.label ?? "お知らせ" };
  }
  if (request.time === null || !readTime(request.time)) return { ok: false, reason: "no_time" };
  let at: number;
  if (request.date === "tomorrow") {
    at = tomorrowEpoch(request.time, now);
  } else if (request.date) {
    at = jstEpoch(request.date, request.time);
  } else {
    at = jstEpoch(jstDateOf(now), request.time);
    if (at <= now) at += DAY_MS;
  }
  if (at <= now) return { ok: false, reason: "past" };
  if (at - now > ALARM_MAX_AHEAD_MS) return { ok: false, reason: "too_far" };
  return { ok: true, at, label: request.label ?? (request.target === "watch" ? "お知らせ" : "起床") };
}

const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];

/** カードの見出しの時刻。「今日」「明日」はその言葉で、それ以外は「12月16日(水)」。 */
export function alarmWhenLabel(at: number, now: number): string {
  const local = new Date(at + JST_OFFSET_MS);
  const time = `${local.getUTCHours()}:${String(local.getUTCMinutes()).padStart(2, "0")}`;
  const target = jstDateOf(at);
  if (target === jstDateOf(now)) return `今日 ${time}`;
  if (target === jstDateOf(now + DAY_MS)) return `明日 ${time}`;
  return `${local.getUTCMonth() + 1}月${local.getUTCDate()}日(${WEEKDAYS[local.getUTCDay()]}) ${time}`;
}

export const ALARM_TARGET_ERRORS: Record<Exclude<AlarmTarget, { ok: true }>["reason"], string> = {
  no_time: "時刻を読み取れませんでした。「7時に起こして」のように時刻を添えて頼み直してください。",
  no_seconds: "長さを読み取れませんでした。1秒から7日までで、「2分後にApple Watchで知らせて」のように頼み直してください。",
  past: "その時刻はもう過ぎています。",
  too_far: "7日より先のアラームはここからは設定できません。",
};

/** 長さ指定の予約は秒まで出す（「今日 14:28:30」）。 */
export function alarmClockLabel(at: number, now: number): string {
  return `${alarmWhenLabel(at, now)}:${String(new Date(at).getUTCSeconds()).padStart(2, "0")}`;
}

/** 「30秒後」「2分後」「1時間30分後」。 */
export function alarmAfterLabel(seconds: number): string {
  const units: [number, string][] = [[86400, "日"], [3600, "時間"], [60, "分"], [1, "秒"]];
  let rest = seconds;
  let text = "";
  for (const [size, unit] of units) {
    const count = Math.floor(rest / size);
    if (count > 0) text += `${count}${unit}`;
    rest %= size;
  }
  return `${text}後`;
}

/**
 * WatchのMorrow（#1756）の状態。`watchQuery` の `watch` から読む。#1756より前のアプリは返さないので null。
 * `armedId` はWatchが止めるまで続く振動として予約済みの1件（スマートアラームは同時に1件しか予約できない）。
 */
export type NativeWatchStatus = { paired: boolean; installed: boolean; armedId: string | null };

/** 予約ごとのWatchの状態。`later` は36時間より先（まだWatchで振動として予約できない）。 */
export type WatchAlarmState = "armed" | "waiting" | "later" | "no_app" | "unpaired" | "unknown";

export function watchAlarmState(watch: NativeWatchStatus | null, alarm: { id: string; at: number }, now: number): WatchAlarmState {
  if (!watch) return "unknown";
  if (!watch.paired) return "unpaired";
  if (!watch.installed) return "no_app";
  if (watch.armedId === alarm.id) return "armed";
  return alarm.at - now > WATCH_ALARM_MAX_AHEAD_MS ? "later" : "waiting";
}

/**
 * Watchが振動として予約済みの1件が、iPhoneの予約にもう無い（カードで取り消した・置き換えた）か。
 * Watchの予約（`start(at:)` の実行枠）はWatchでMorrowを開いたときにしか取り消せないので、それまでは残っている。
 * その時刻に起こされてもWatchは一覧に無い予約を鳴らさずに終えるが、表示上は「まだ反映されていない」と知らせる。
 */
export function watchHasStaleArmed(watch: NativeWatchStatus | null, alarms: { id: string }[]): boolean {
  return !!watch?.armedId && !alarms.some((alarm) => alarm.id === watch.armedId);
}

export const WATCH_STALE_TEXT =
  "取り消した予約がApple Watchにまだ残っています。WatchでMorrowを開くと取り消されます（開かなくても、その時刻には鳴らさずに終えます）。";

/** 予約ごとに出す一言。null は何も出さない（古いアプリ。従来の通知だけ）。 */
export function watchAlarmStateText(state: WatchAlarmState): string | null {
  switch (state) {
    case "armed":
      return "Apple Watchで止めるまで振動します。";
    case "later":
      return "36時間より先のため、いまは通常の通知だけです。36時間前を過ぎてから、Apple Watchに「振動の予約」の通知が出たらタップしてください（出なければApple WatchでMorrowを開く）。止めるまで振動で予約されます（近い1件だけ）。";
    case "waiting":
      return "まだApple Watchで振動の予約ができていません。Apple Watchに「振動の予約」の通知が出たらタップしてください。出なければ、この時刻の前にApple WatchでMorrowを開くと予約されます（近い1件だけ）。予約されない場合も通常の通知は届きます。";
    case "no_app":
      return "Apple WatchにMorrowが入っていません。Watchアプリの「マイウォッチ」からMorrowをインストールすると、止めるまで振動で知らせます。いまは通常の通知だけです。";
    case "unpaired":
      return "ペアリングされたApple Watchが見つかりません。通常の通知だけ予約しました。";
    default:
      return null;
  }
}

/**
 * 殻の口が返す実行中のタイマー（#1674）。`seconds` は設定した長さ（残り秒そのものではない）。
 * `endsAt` は鳴る時刻（エポックミリ秒。#1692）で、残り時間の表示に使う。古い殻は返さない。
 */
export type NativeTimer = { id: string; seconds: number; endsAt?: number };

/** 殻の `query` の答え。読めない値は「使えない」に倒す。 */
export type NativeAlarmStatus = {
  available: boolean;
  /** 許可の状態（`notDetermined`・`authorized`・`denied`）。 */
  authorization: "notDetermined" | "authorized" | "denied" | null;
  /** Morrowが予約済みのアラーム（固定の時刻のものだけ）。 */
  alarms: { id: string; at: number }[];
  /** Morrowが開始したタイマー（#1674）。古い殻は返さないので空になる。 */
  timers: NativeTimer[];
  /**
   * 殻がタイマー（#1674）の口を持つか。古いアプリは `timers` を返さない（`available: true` のまま）ので、
   * これが false のときは「アプリを更新」を出す。
   */
  timersSupported: boolean;
  /** 残り時間をロック画面へ出せるか（#1692のライブアクティビティ）。それより前のアプリは返さない。 */
  timerActivity: boolean;
  /** WatchのMorrowの状態（`watchQuery` だけ。#1756）。古いアプリ・iPhoneのアラームでは null。 */
  watch: NativeWatchStatus | null;
};

function readWatchStatus(value: unknown): NativeWatchStatus | null {
  const record = asRecord(value);
  if (!record || typeof record.paired !== "boolean" || typeof record.installed !== "boolean") return null;
  return {
    paired: record.paired,
    installed: record.installed,
    armedId: typeof record.armedId === "string" && record.armedId !== "" ? record.armedId : null,
  };
}

export function readNativeAlarmStatus(reply: unknown): NativeAlarmStatus {
  const record = asRecord(reply);
  if (!record || record.available !== true) return { available: false, authorization: null, alarms: [], timers: [], timersSupported: false, timerActivity: false, watch: null };
  const authorization =
    record.authorization === "notDetermined" || record.authorization === "authorized" || record.authorization === "denied"
      ? record.authorization
      : null;
  const alarms = Array.isArray(record.alarms)
    ? record.alarms.flatMap((item) => {
        const alarm = asRecord(item);
        return alarm && typeof alarm.id === "string" && typeof alarm.at === "number" && Number.isFinite(alarm.at)
          ? [{ id: alarm.id, at: alarm.at }]
          : [];
      })
    : [];
  // `timers` を返さない殻は #1674 より前のアプリ（タイマーの口が無い）
  const timersSupported = Array.isArray(record.timers);
  const timers = Array.isArray(record.timers)
    ? record.timers.flatMap((item) => {
        const timer = asRecord(item);
        return timer && typeof timer.id === "string" && typeof timer.seconds === "number" && Number.isFinite(timer.seconds) && timer.seconds > 0
          ? [
              {
                id: timer.id,
                seconds: timer.seconds,
                ...(typeof timer.endsAt === "number" && Number.isFinite(timer.endsAt) ? { endsAt: timer.endsAt } : {}),
              },
            ]
          : [];
      })
    : [];
  return { available: true, authorization, alarms, timers, timersSupported, timerActivity: record.timerActivity === true, watch: readWatchStatus(record.watch) };
}

export type NativeScheduleResult =
  | { status: "scheduled"; id: string }
  | { status: "denied" | "unavailable" | "failed" | "rejected" };

export function readNativeScheduleReply(reply: unknown): NativeScheduleResult {
  const record = asRecord(reply);
  if (record?.status === "scheduled" && typeof record.id === "string" && record.id !== "") return { status: "scheduled", id: record.id };
  if (record?.status === "denied" || record?.status === "unavailable" || record?.status === "rejected") return { status: record.status };
  return { status: "failed" };
}

/** 同じ時刻（分単位）のアラームがすでにあるか。押し直しで二重に作らない。 */
export function existingAlarmAt(alarms: NativeAlarmStatus["alarms"], at: number): { id: string; at: number } | null {
  return alarms.find((alarm) => Math.floor(alarm.at / 60_000) === Math.floor(at / 60_000)) ?? null;
}

/**
 * 置き換えのボタンの文言。取り消すのは予約中の「ほかの全部」なので、押す前に分かるように対象を書く（#1655）。
 */
export function alarmReplaceLabel(count: number, firstAt: number, now: number): string {
  return count === 1 ? `${alarmWhenLabel(firstAt, now)}と置き換える` : `すべて（${count}件）と置き換える`;
}

/**
 * アラームを設定できないときの説明。iPhoneアプリの中なのに口が無いのは、Webの反映より古いアプリ（#1646より前の版）。
 * `hasHandler` は殻の口があるか、`inApp` はUAに `MorrowIOS/` があるか。
 */
export function alarmUnavailableText(hasHandler: boolean, inApp: boolean): string {
  if (hasHandler) return "このiPhoneではアラームを設定できません（iOS 26以降が必要です）。";
  if (inApp) return "アラームの設定には新しい版のMorrowアプリが必要です。TestFlightからアプリを更新してください。";
  return "アラームはiPhoneアプリ（iOS 26以降）でだけ設定できます。";
}
