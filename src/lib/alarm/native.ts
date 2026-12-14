/**
 * iOSアプリの殻のアラームの口（`morrowAlarm`。`ios/Morrow/AlarmProvider.swift`）を呼ぶ。#1646。
 * 殻の外（ブラウザ）・古い殻・iOS 26より前では「使えない」を返す。予約した時刻はどこにも保存しない。
 *
 * クライアント専用。
 */

import {
  NATIVE_ALARM_HANDLER,
  readNativeAlarmStatus,
  readNativeScheduleReply,
  type NativeAlarmStatus,
  type NativeScheduleResult,
} from "@/lib/alarm/core";

type NativeHandler = { postMessage: (body: unknown) => Promise<unknown> };

function nativeHandler(): NativeHandler | null {
  if (typeof window === "undefined") return null;
  const handlers = (window as unknown as { webkit?: { messageHandlers?: Record<string, NativeHandler | undefined> } }).webkit
    ?.messageHandlers;
  const handler = handlers?.[NATIVE_ALARM_HANDLER];
  return handler && typeof handler.postMessage === "function" ? handler : null;
}

/** 殻の中か（口があるか）。iOS 26より前の殻でも真になる（使えるかは `alarmStatus()` で確かめる）。 */
export function isNativeAlarmShell(): boolean {
  return nativeHandler() !== null;
}

/** 使えるか・許可・予約済みのMorrowのアラーム。許可は求めない。 */
export async function alarmStatus(target?: "watch"): Promise<NativeAlarmStatus> {
  const handler = nativeHandler();
  if (!handler) return readNativeAlarmStatus(null);
  try {
    return readNativeAlarmStatus(await handler.postMessage({ action: target === "watch" ? "watchQuery" : "query" }));
  } catch {
    return readNativeAlarmStatus(null);
  }
}

/** 1回限りのアラームを予約する。初回は殻がAlarmKitの許可を求める。 */
export async function scheduleAlarm(at: number, label: string, target?: "watch"): Promise<NativeScheduleResult> {
  const handler = nativeHandler();
  if (!handler) return { status: "unavailable" };
  try {
    return readNativeScheduleReply(await handler.postMessage({ action: target === "watch" ? "watchSchedule" : "schedule", at, label }));
  } catch {
    return { status: "failed" };
  }
}

/** 押した時点から `seconds` 秒後に鳴るタイマーを開始する（#1674）。初回は殻がAlarmKitの許可を求める。 */
export async function startTimer(seconds: number, label: string): Promise<NativeScheduleResult> {
  const handler = nativeHandler();
  if (!handler) return { status: "unavailable" };
  try {
    return readNativeScheduleReply(await handler.postMessage({ action: "timer", seconds, label }));
  } catch {
    return { status: "failed" };
  }
}

/** Morrowが予約したアラームを取り消す。 */
export async function cancelAlarm(id: string, target?: "watch"): Promise<boolean> {
  const handler = nativeHandler();
  if (!handler) return false;
  try {
    const reply = (await handler.postMessage({ action: target === "watch" ? "watchCancel" : "cancel", id })) as { status?: unknown } | null;
    return reply?.status === "ok";
  } catch {
    return false;
  }
}
