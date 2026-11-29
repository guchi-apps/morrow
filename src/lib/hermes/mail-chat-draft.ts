/**
 * メール本文の画面で書いた頼みごとを、チャット画面へ渡す控え（#1284）。
 * URLに本文を載せないよう、端末の sessionStorage に1件だけ置き、チャット画面が読んだら消す（読めるのは1回だけ）。
 */

const KEY = "morrow-mail-chat-draft:v1";
/** 控えの有効時間。押してから画面が開くまでのつなぎなので短くする。 */
const TTL_MS = 10 * 60 * 1000;

type Draft = { mailId: string; text: string; at: number };

function storage(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

export function saveMailChatDraft(mailId: string, text: string): void {
  try {
    storage()?.setItem(KEY, JSON.stringify({ mailId, text, at: Date.now() } satisfies Draft));
  } catch {
    // 置けなくても、チャット画面の入力欄から送り直せる
  }
}

/** そのメールの控えを取り出して消す。無い・別のメール・古いときはnull。 */
export function takeMailChatDraft(mailId: string): string | null {
  const store = storage();
  if (!store) return null;
  try {
    const raw = store.getItem(KEY);
    if (raw === null) return null;
    store.removeItem(KEY);
    const draft = JSON.parse(raw) as Partial<Draft> | null;
    if (!draft || draft.mailId !== mailId || typeof draft.text !== "string" || typeof draft.at !== "number") return null;
    if (Date.now() - draft.at > TTL_MS) return null;
    return draft.text.trim() === "" ? null : draft.text;
  } catch {
    return null;
  }
}
