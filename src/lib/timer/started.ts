/**
 * タイマーカードから開始した印（#1681）。カードは画面の移動や受け直しで作り直されるので、コンポーネントのstateだけに
 * 持つと「タイマーを開始」がまた出て、同じ長さのタイマーが2本になる。端末にだけ、カードのid→タイマーのidを覚える
 * （秒数・ラベルは持たない。サーバーへは送らない）。`test/timer-card.test.ts` が固定する。
 *
 * 保存できない環境（プライベートウインドウなど）はメモリだけで持つ。
 */

export const STARTED_TIMERS_KEY = "morrow:started-timers";

/** 印を残す長さ。タイマーは最長24時間なので、それを過ぎた印は要らない。 */
const KEEP_MS = 24 * 60 * 60 * 1000;

type Mark = { id: string; at: number };

export type StartedTimerStorage = Pick<Storage, "getItem" | "setItem">;

const memory = new Map<string, Mark>();

function browserStorage(): StartedTimerStorage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

/** 保存してある印（読めない値・期限切れは捨てる）にメモリの分を重ねる。 */
function load(storage: StartedTimerStorage | null, now: number): Map<string, Mark> {
  const marks = new Map<string, Mark>();
  try {
    const saved: unknown = JSON.parse(storage?.getItem(STARTED_TIMERS_KEY) ?? "{}");
    if (typeof saved === "object" && saved !== null) {
      for (const [cardId, value] of Object.entries(saved)) {
        const mark = value as Partial<Mark> | null;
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

function save(storage: StartedTimerStorage | null, marks: Map<string, Mark>): void {
  try {
    storage?.setItem(STARTED_TIMERS_KEY, JSON.stringify(Object.fromEntries(marks)));
  } catch {
    // 保存できなくてもメモリには残る
  }
}

/** このカードから開始したタイマーのid。無ければ null。 */
export function startedTimerOf(cardId: string | undefined, now = Date.now(), storage = browserStorage()): string | null {
  if (!cardId) return null;
  return load(storage, now).get(cardId)?.id ?? null;
}

/** 開始した印を付ける。 */
export function markStartedTimer(cardId: string | undefined, timerId: string, now = Date.now(), storage = browserStorage()): void {
  if (!cardId) return;
  const marks = load(storage, now);
  const mark = { id: timerId, at: now };
  marks.set(cardId, mark);
  memory.set(cardId, mark);
  save(storage, marks);
}

/** 取り消したタイマーの印を外す。取り消したのがどのカードでも、開始したカードの印が外れる（#1685）。 */
export function unmarkStartedTimer(timerId: string, now = Date.now(), storage = browserStorage()): void {
  const marks = load(storage, now);
  for (const [cardId, mark] of marks) {
    if (mark.id !== timerId) continue;
    marks.delete(cardId);
    memory.delete(cardId);
  }
  save(storage, marks);
}
