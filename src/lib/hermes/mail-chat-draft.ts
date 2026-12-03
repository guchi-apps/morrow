/**
 * メール本文の画面で書いた頼みごとを、チャット画面へ渡す控え（#1284）。
 * URLに本文を載せないよう、端末の sessionStorage に1件だけ置き、チャット画面が読んだら消す（送るために取り出せるのは1回だけ）。
 * 件名・差出人も添え、チャット画面へ切り替わる間は消さずに読んで表示する（#1356）。
 */

const KEY = "morrow-mail-chat-draft:v1";
/** 控えの有効時間。押してから画面が開くまでのつなぎなので短くする。 */
const TTL_MS = 10 * 60 * 1000;

export type MailDraftHeader = { subject: string; from: string };

type Draft = { mailId: string; text: string; at: number } & Partial<MailDraftHeader>;

function storage(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

export function saveMailChatDraft(mailId: string, text: string, header?: MailDraftHeader): void {
  try {
    storage()?.setItem(KEY, JSON.stringify({ mailId, text, at: Date.now(), ...header } satisfies Draft));
  } catch {
    // 置けなくても、チャット画面の入力欄から送り直せる
  }
}

function parseDraft(raw: string | null, mailId: string): Draft | null {
  if (raw === null) return null;
  const draft = JSON.parse(raw) as Partial<Draft> | null;
  if (!draft || draft.mailId !== mailId || typeof draft.text !== "string" || typeof draft.at !== "number") return null;
  if (Date.now() - draft.at > TTL_MS || draft.text.trim() === "") return null;
  return draft as Draft;
}

/** そのメールの控えを取り出して消す。無い・別のメール・古いときはnull。 */
export function takeMailChatDraft(mailId: string): string | null {
  const store = storage();
  if (!store) return null;
  try {
    const raw = store.getItem(KEY);
    store.removeItem(KEY);
    return parseDraft(raw, mailId)?.text ?? null;
  } catch {
    return null;
  }
}

/** そのメールの控えを消さずに読む（送る前の表示用。#1356）。 */
export function peekMailChatDraft(mailId: string): ({ text: string } & MailDraftHeader) | null {
  try {
    const draft = parseDraft(storage()?.getItem(KEY) ?? null, mailId);
    if (!draft) return null;
    return { text: draft.text, subject: typeof draft.subject === "string" ? draft.subject : "", from: typeof draft.from === "string" ? draft.from : "" };
  } catch {
    return null;
  }
}
