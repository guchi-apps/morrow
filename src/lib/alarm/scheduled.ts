/**
 * 長さ指定のアラームカード（#1755）から予約した印。押した時点から数えるので時刻では見分けられず、カードが作り直されると
 * 二重に予約できてしまう。端末にだけ、カードのid→予約（id・鳴る時刻）を覚える（サーバーへは送らない）。
 * タイマーの `src/lib/timer/started.ts` と同じ形。保存できない環境はメモリだけで持つ。`test/alarm-card.test.ts` が固定する。
 */

const SCHEDULED_ALARMS_KEY = "morrow:scheduled-alarms";

/** 印を残す長さ。予約は7日先まで。 */
const KEEP_MS = 8 * 24 * 60 * 60 * 1000;

export type ScheduledMark = { id: string; at: number };
type Storable = Pick<Storage, "getItem" | "setItem">;

const memory = new Map<string, ScheduledMark>();

function browserStorage(): Storable | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

function load(storage: Storable | null, now: number): Map<string, ScheduledMark> {
  const marks = new Map<string, ScheduledMark>();
  try {
    const saved: unknown = JSON.parse(storage?.getItem(SCHEDULED_ALARMS_KEY) ?? "{}");
    if (typeof saved === "object" && saved !== null) {
      for (const [cardId, value] of Object.entries(saved)) {
        const mark = value as Partial<ScheduledMark> | null;
        if (mark && typeof mark.id === "string" && typeof mark.at === "number") marks.set(cardId, { id: mark.id, at: mark.at });
      }
    }
  } catch {
    // 読めなければメモリの分だけを使う
  }
  for (const [cardId, mark] of memory) marks.set(cardId, mark);
  for (const [cardId, mark] of marks) {
    if (now - mark.at > KEEP_MS) marks.delete(cardId);
  }
  return marks;
}

function save(storage: Storable | null, marks: Map<string, ScheduledMark>): void {
  try {
    storage?.setItem(SCHEDULED_ALARMS_KEY, JSON.stringify(Object.fromEntries(marks)));
  } catch {
    // 保存できなくてもメモリには残る
  }
}

export function scheduledAlarmOf(cardId: string | undefined, now = Date.now(), storage = browserStorage()): ScheduledMark | null {
  if (!cardId) return null;
  return load(storage, now).get(cardId) ?? null;
}

export function markScheduledAlarm(cardId: string | undefined, mark: ScheduledMark, now = Date.now(), storage = browserStorage()): void {
  if (!cardId) return;
  const marks = load(storage, now);
  marks.set(cardId, mark);
  memory.set(cardId, mark);
  save(storage, marks);
}

/** 取り消した予約の印を外す。どのカードから取り消しても、予約したカードの印が外れる。 */
export function unmarkScheduledAlarm(alarmId: string, now = Date.now(), storage = browserStorage()): void {
  const marks = load(storage, now);
  for (const [cardId, mark] of marks) {
    if (mark.id !== alarmId) continue;
    marks.delete(cardId);
    memory.delete(cardId);
  }
  save(storage, marks);
}
