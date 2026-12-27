/**
 * タイマー・ストップウォッチを「発言を送った時刻」から数える（#1846）ための、端末の控え。`test/timer-spoken.test.ts` が固定する。
 *
 * 控えは2つで、どちらも端末にだけ24時間持つ（秒数・ラベル・発言の文は持たない。サーバーへは送らない）。
 * - この端末が送った発言の時刻: 自動で始めるのは送った端末だけにする（別の端末が同じターンを見ていても始めない）
 * - 自動で扱ったカードのid: 取り消し・鳴り終えた後に画面が作り直されても、もう一度は始めない
 *
 * 時刻はどれも送った端末の時計の値（サーバーは受けた値をカードへ写すだけ）。
 */

export const SPOKEN_KEY = "morrow:spoken-turns";

const KEEP_MS = 24 * 60 * 60 * 1000;

export type SpokenStorage = Pick<Storage, "getItem" | "setItem">;

/** 送信の本文・カードの時刻を読む。エポックミリ秒の正の整数だけ。 */
export function parseSpokenAt(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;
}

/** 鍵（`sent:<時刻>`・`card:<id>`）→ 控えた時刻。保存できない環境のためにメモリにも持つ。 */
const memory = new Map<string, number>();

function browserStorage(): SpokenStorage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

function load(storage: SpokenStorage | null, now: number): Map<string, number> {
  const marks = new Map<string, number>();
  try {
    const saved: unknown = JSON.parse(storage?.getItem(SPOKEN_KEY) ?? "{}");
    if (typeof saved === "object" && saved !== null) {
      for (const [key, at] of Object.entries(saved)) if (typeof at === "number") marks.set(key, at);
    }
  } catch {
    // 読めなければメモリの分だけを使う
  }
  for (const [key, at] of memory) marks.set(key, at);
  for (const [key, at] of marks) if (now - at > KEEP_MS) marks.delete(key);
  return marks;
}

function put(key: string, now: number, storage: SpokenStorage | null): void {
  const marks = load(storage, now);
  marks.set(key, now);
  memory.set(key, now);
  try {
    storage?.setItem(SPOKEN_KEY, JSON.stringify(Object.fromEntries(marks)));
  } catch {
    // 保存できなくてもメモリには残る
  }
}

export function markSentHere(spokenAt: number, now = Date.now(), storage = browserStorage()): void {
  put(`sent:${spokenAt}`, now, storage);
}

export function wasSentHere(spokenAt: number, now = Date.now(), storage = browserStorage()): boolean {
  return load(storage, now).has(`sent:${spokenAt}`);
}

export function markCardHandled(cardId: string, now = Date.now(), storage = browserStorage()): void {
  put(`card:${cardId}`, now, storage);
}

export function wasCardHandled(cardId: string, now = Date.now(), storage = browserStorage()): boolean {
  return load(storage, now).has(`card:${cardId}`);
}

/** このカードを自動で始めてよいか。送った端末で、まだ一度も扱っていないカードだけ。 */
export function canAutoStart(
  request: { cardId?: string; spokenAt?: number },
  now = Date.now(),
  storage = browserStorage(),
): request is { cardId: string; spokenAt: number } {
  const { cardId, spokenAt } = request;
  if (!cardId || spokenAt === undefined) return false;
  return wasSentHere(spokenAt, now, storage) && !wasCardHandled(cardId, now, storage);
}
