/**
 * YoteiFlowへ返す「予定・移動に紐づけたメール」（#1417・yoteiflow#1843）のうち、DB・ネットワークに触れない部分。
 * 契約の正はIssue #1417と `docs/external-tool-contracts.md`。`test/mail-linked.test.ts` が固定する。
 * 件名・差出人は応答に載せるだけで、保存もログ出力もしない（#732）。
 */

import { isMailMessageId } from "@/lib/mail/contract";

export const LINKED_MAIL_MAX = 10;
/** 全体の打ち切り（YoteiFlow側のタイムアウトは20秒）。 */
export const LINKED_MAIL_DEADLINE_MS = 15_000;

export type LinkedQuery = { owner: string; kind: "event" | "travel"; targetId: string };

export function parseLinkedQuery(params: URLSearchParams): LinkedQuery | null {
  const owner = (params.get("owner") ?? "").trim();
  const kind = params.get("kind");
  const targetId = params.get("targetId") ?? "";
  if (!owner || owner.length > 320) return null;
  if (kind !== "event" && kind !== "travel") return null;
  // YoteiFlowが送る長さ（200文字まで）は断らない。保存できない長さは呼び出し側が空で返す（400は「取得できなかった」になる）
  if (!/^[\x21-\x7e]{1,1024}$/.test(targetId)) return null;
  return { owner, kind, targetId };
}

export type LinkedRow = { messageId: string; rfcMessageId: string | null };

export type LinkedMail =
  | { messageId: string; status: "ok"; subject: string; from: string; receivedAt: string | null }
  | { messageId: string; status: "not_found" | "error"; subject: null; from: null; receivedAt: null };

export type LinkedFetch =
  | { ok: true; id: string; subject: string; from: string; receivedAt: number | null }
  | { ok: false; kind: string };

function failed(messageId: string, status: "not_found" | "error"): LinkedMail {
  return { messageId, status, subject: null, from: null, receivedAt: null };
}

/**
 * 各メールを並列に引く。1件の失敗・遅延はその行だけ `error` にする。同じ今のIDになった行は1件にまとめる。
 * `fetchMail` に渡す `signal` は全体の打ち切りで中断される。
 */
export async function collectLinkedMails(
  rows: readonly LinkedRow[],
  fetchMail: (row: LinkedRow, signal: AbortSignal) => Promise<LinkedFetch>,
  deadlineMs: number = LINKED_MAIL_DEADLINE_MS,
): Promise<LinkedMail[]> {
  const abort = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      abort.abort();
      resolve(null);
    }, deadlineMs);
  });
  try {
    const mails = await Promise.all(
      rows.slice(0, LINKED_MAIL_MAX).map(async (row): Promise<LinkedMail> => {
        try {
          const result = await Promise.race([fetchMail(row, abort.signal), deadline]);
          if (!result) return failed(row.messageId, "error");
          if (!result.ok) return failed(row.messageId, result.kind === "not_found" ? "not_found" : "error");
          const received = result.receivedAt === null ? null : new Date(result.receivedAt);
          return {
            messageId: isMailMessageId(result.id) ? result.id : row.messageId,
            status: "ok",
            subject: result.subject,
            from: result.from,
            receivedAt: received && !Number.isNaN(received.getTime()) ? received.toISOString() : null,
          };
        } catch {
          return failed(row.messageId, "error");
        }
      }),
    );
    return mails.filter((mail, index) => mails.findIndex((other) => other.messageId === mail.messageId) === index);
  } finally {
    clearTimeout(timer);
  }
}
