import { fetchFilteredPage, singleAccountKey, type AccountFilter } from "@/lib/mail/account-filter";
import { forgetMailBodies, readMailBody, writeMailBody } from "@/lib/mail/body-cache";
import { cachedMailList, forgetMailListOps, invalidateMailList, mailListKey, patchMailList } from "@/lib/mail/list-cache";
import { isMailListOp } from "@/lib/mail/list-ops";
import { forgetSharedToken, sharedTokenOrEnv } from "@/lib/shared-token";

import {
  isMailAccountKey,
  inferMailAccounts,
  isMailOwner,
  isTransientMailStatus,
  isMailAttachmentId,
  parseMailActionResponse,
  parseMailAttachmentResponse,
  parseMailFailure,
  parseMailListResponse,
  parseMailMessageResponse,
  type MailAction,
  type MailActionResult,
  type MailAttachmentContent,
  type MailFailureKind,
  type MailListPage,
  type MailMessageResult,
  type MailViewKey,
} from "@/lib/mail/contract";

/**
 * AIDEのメールAPI（`/api/mail/*`）を叩く（#683）。**サーバー専用。**
 *
 * - 認証は共有トークン `AIDE_MAIL_API_TOKEN`（issue-deck）。取れなければ同名の環境変数（手元のスタブ用。本番では配らない）
 * - **応答の `owner` とログイン中（cronでは判定する利用者）のメールを必ず照合し、違えば `not_owner` として中身を捨てる**。
 *   トークンは「Morrowのサーバー」を表すだけで、利用者を区別しないため
 * - **整理の操作はAIDEが変更した後で `owner` を返す**ので、送る前に毎回、対象の1通目の本文を引いて `owner` を照合してから送る。
 *   照合の結果をプロセス内に持ち回さない——Next.jsはページとRoute Handlerで別のモジュールを持つことがあり、手元で実際に、
 *   持ち主が変わった後も別の経路に残った古い照合結果で操作が通った。応答の `owner` も事後に照合する
 * - 件名・差出人・本文・IDはログに出さない（失敗の種類とHTTPステータスだけ）
 */

const TOKEN_NAME = "AIDE_MAIL_API_TOKEN";
const DEFAULT_BASE_URL = "https://aide.gucchii.com";
/** Gmail・IMAPの複数アカウントを束ねると遅いことがある。cron（15分ごと）とも重ならない長さに収める。 */
const TIMEOUT_MS = 25_000;

export type MailUser = { id: string; email: string | null };

export type MailOutcome<T> = { ok: true; value: T } | { ok: false; kind: MailFailureKind; message: string | null };

function baseUrl(): string {
  return (process.env.AIDE_MAIL_API_URL || DEFAULT_BASE_URL).replace(/\/+$/, "");
}

/** 断られた直後・届かなかった直後の、やり直しまでの待ち（#767）。 */
const RETRY_DELAY_MS = 400;

/**
 * AIDEを1回呼ぶ。届かない・一時的な断り（`isTransientMailStatus()`）は1回だけやり直す（#767。連続操作の重なりで一時的に断られる）。
 * 取り直しても二重に効かない呼び出し（読み取り・アーカイブ等）だけ `retry: true` で呼ぶ。
 */
async function call(path: string, init: RequestInit = {}, retry = true): Promise<{ status: number; json: unknown } | MailOutcome<never>> {
  const first = await callOnce(path, init);
  const transient = "ok" in first ? !first.ok && first.kind === "unreachable" : isTransientMailStatus(first.status, first.json);
  if (!retry || !transient) return first;
  await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
  return callOnce(path, init);
}

async function callOnce(path: string, init: RequestInit = {}): Promise<{ status: number; json: unknown } | MailOutcome<never>> {
  const token = await sharedTokenOrEnv(TOKEN_NAME, process.env.AIDE_MAIL_API_TOKEN || undefined);
  if (!token) {
    console.error("[aide-bot] メールAPI: AIDE_MAIL_API_TOKEN を取れない（issue-deckの共有トークンが未登録か、接続設定が無い）");
    return { ok: false, kind: "unconfigured", message: null };
  }

  let response: Response;
  try {
    response = await fetch(`${baseUrl()}${path}`, {
      ...init,
      headers: { ...init.headers, authorization: `Bearer ${token}`, accept: "application/json" },
      cache: "no-store",
      signal: init.signal ?? AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    console.error(`[aide-bot] メールAPI: AIDEに届かない（${error instanceof Error ? error.name : "不明"}）`);
    return { ok: false, kind: "unreachable", message: null };
  }

  // 再発行で古い値が失効した回は、次の呼び出しで取り直させる
  if (response.status === 401) forgetSharedToken(TOKEN_NAME);

  let json: unknown = null;
  try {
    json = await response.json();
  } catch {
    json = null;
  }
  return { status: response.status, json };
}

function failureOf(status: number, json: unknown, label: string): MailOutcome<never> {
  const { kind, message } = parseMailFailure(json, status);
  console.warn(`[aide-bot] メールAPI: ${label}に失敗した（HTTP ${status} ${kind}）`);
  return { ok: false, kind, message };
}

function notOwner(user: MailUser, label: string): MailOutcome<never> {
  // 持ち主のアドレスはログに出さない（利用者の識別子だけ）
  console.warn(`[aide-bot] メールAPI: ${label}の持ち主がログイン中の利用者（${user.id}）と一致しない`);
  return { ok: false, kind: "not_owner", message: null };
}

export type MailListQuery = {
  view?: MailViewKey;
  labelId?: string | null;
  /** 複数アカウント時、このアカウントだけを取る（AIDEの `acct`）。 */
  account?: string | null;
  q?: string;
  pageToken?: string | null;
  /** UNIX時刻（ミリ秒）。そのページのうち、受信がこれ以降のものだけ。 */
  since?: number | null;
};

export async function listMail(user: MailUser, query: MailListQuery = {}): Promise<MailOutcome<MailListPage>> {
  const params = new URLSearchParams();
  if (query.labelId) params.set("label", query.labelId);
  else if (query.view && query.view !== "inbox") params.set("view", query.view);
  if (query.account && isMailAccountKey(query.account)) params.set("acct", query.account);
  if (query.q) params.set("q", query.q.slice(0, 200));
  if (query.pageToken) params.set("page", query.pageToken);
  if (query.since != null) params.set("since", String(Math.max(0, Math.floor(query.since))));
  const search = params.toString();

  const result = await call(`/api/mail/messages${search ? `?${search}` : ""}`);
  if ("ok" in result) return result;
  if (result.status !== 200) return failureOf(result.status, result.json, "一覧の取得");

  const page = parseMailListResponse(result.json);
  if (!page) return failureOf(result.status, null, "一覧の読み取り");
  if (!isMailOwner(page.owner, user.email)) return notOwner(user, "一覧");

  return { ok: true, value: page };
}

/** `waitFresh`: 古いキャッシュを返さず、取り直しの完了を待つ（#1389）。 */
export type ListCacheOptions = { waitFresh?: boolean };

/**
 * 画面（`/mail`）用の一覧。短期キャッシュを通す（#823。`list-cache.ts`）。
 * 新着確認・チャット文脈など、最新が要る経路は `listMail()` を直接呼ぶ。持ち主の照合は取得時（`listMail()`）に済んでいる。
 */
export async function listMailCached(user: MailUser, query: MailListQuery = {}, options: ListCacheOptions = {}): Promise<MailOutcome<MailListPage>> {
  const key = mailListKey(user.id, user.email, JSON.stringify([query.view ?? "inbox", query.labelId ?? null, query.account ?? null, query.q ?? "", query.pageToken ?? null]));
  return cachedMailList(user.id, key, () => listMail(user, query), Date.now(), options);
}

/**
 * 画面（`/mail`）用の一覧をアカウントの選択で絞って取る（#829）。
 * 1つだけの選択はAIDEの `acct` へ渡す。それ以外（既定・2つ以上）は全アカウントを取ってMorrow側で絞り、
 * 1ページだけ取って絞る（足し取りはしない。続きは画面のスクロールで `/api/mail/list` から取る。#887）。キャッシュは取得条件だけを鍵にするので、チップの切り替えでAIDEへ取り直さない。
 */
export async function listMailForPage(
  user: MailUser,
  query: Omit<MailListQuery, "account"> & { filter: AccountFilter },
  options: ListCacheOptions = {},
): Promise<MailOutcome<MailListPage>> {
  const { filter, ...rest } = query;
  const single = singleAccountKey(filter);
  if (single) {
    const result = await listMailCached(user, { ...rest, account: single }, options);
    if (result.ok) result.value.accounts = result.value.accounts ?? inferMailAccounts(result.value.messages);
    return result;
  }
  return fetchFilteredPage((pageToken) => listMailCached(user, { ...rest, account: null, pageToken }, options), filter, rest.pageToken ?? null, inferMailAccounts);
}

export { invalidateMailList };

export type GetMailOptions = {
  /** `id` で引けない（フォルダを移した）ときに、AIDEがこの `Message-ID` で探し直す（aide#967。古いAIDEは無視する）。 */
  rfcMessageId?: string | null;
  signal?: AbortSignal;
};

export async function getMail(user: MailUser, id: string, options: GetMailOptions = {}): Promise<MailOutcome<MailMessageResult>> {
  const query = options.rfcMessageId ? `?${new URLSearchParams({ rfcMessageId: options.rfcMessageId })}` : "";
  const result = await call(`/api/mail/messages/${encodeURIComponent(id)}${query}`, options.signal ? { signal: options.signal } : {});
  if ("ok" in result) return result;
  if (result.status !== 200) return failureOf(result.status, result.json, "本文の取得");

  const message = parseMailMessageResponse(result.json);
  if (!message) return failureOf(result.status, null, "本文の読み取り");
  if (!isMailOwner(message.owner, user.email)) return notOwner(user, "本文");

  return { ok: true, value: message };
}

/**
 * 画面表示用の本文（#1185）。プロセス内に10分持ち、**返すたびに `owner` を照合する**。
 * 整理操作の事前照合・分析・添付などは必ず `getMail()`（毎回AIDEから取得）を使う。
 */
export async function getMailCached(user: MailUser, id: string): Promise<MailOutcome<MailMessageResult>> {
  const hit = readMailBody<MailMessageResult>(user.id, id);
  if (hit) {
    if (!isMailOwner(hit.owner, user.email)) {
      forgetMailBodies(user.id, [id]);
      return notOwner(user, "本文");
    }
    return { ok: true, value: hit };
  }
  const result = await getMail(user, id);
  if (result.ok) writeMailBody(user.id, id, result.value);
  return result;
}

/** 先読み中の利用者（利用者ごとに1本へ束ねる）。 */
const prefetching = new Set<string>();

/** 先頭の数通の本文を裏で取って持っておく。重なって呼ばれたら何もしない。失敗は黙って捨てる。 */
export async function prefetchMailBodies(user: MailUser, ids: string[]): Promise<void> {
  if (prefetching.has(user.id)) return;
  prefetching.add(user.id);
  try {
    for (const id of ids) {
      if (readMailBody(user.id, id)) continue;
      await getMailCached(user, id).catch(() => undefined);
    }
  } finally {
    prefetching.delete(user.id);
  }
}

/** 添付の取り出しは大きい（最大25MB・base64）ので、本文より長く待つ。 */
const ATTACHMENT_TIMEOUT_MS = 60_000;

/**
 * 添付1件の中身（#1101・aide#867）。応答の `owner` を照合してから返す。中身・ファイル名はログに出さない。
 * 取り出し口の無い古いAIDEは404になり、`not_found` として返る。
 */
export async function getMailAttachment(user: MailUser, id: string, attachmentId: string): Promise<MailOutcome<MailAttachmentContent>> {
  if (!isMailAttachmentId(attachmentId)) return { ok: false, kind: "invalid_request", message: null };
  const result = await call(`/api/mail/messages/${encodeURIComponent(id)}/attachments/${encodeURIComponent(attachmentId)}`, {
    signal: AbortSignal.timeout(ATTACHMENT_TIMEOUT_MS),
  });
  if ("ok" in result) return result;
  if (result.status !== 200) return failureOf(result.status, result.json, "添付の取得");

  const content = parseMailAttachmentResponse(result.json);
  if (!content) return failureOf(result.status, null, "添付の読み取り");
  if (!isMailOwner(content.owner, user.email)) return notOwner(user, "添付");
  return { ok: true, value: content };
}

/** 同じ操作を2回送っても結果が変わらないもの。一時的な断りの自動やり直しはこれだけ。 */
const IDEMPOTENT_ACTIONS = new Set<MailAction>(["archive", "read", "unread"]);

export async function applyMailAction(
  user: MailUser,
  input: { action: MailAction; ids: string[]; labelId: string | null },
  /** 事前照合で引いた1通目の本文を受け取る（アーカイブ前の `Message-ID` の控え。#1451）。 */
  onProbe?: (message: MailMessageResult) => void,
): Promise<MailOutcome<MailActionResult>> {
  // 事前照合: AIDEは変更した後でしか owner を返さないので、送る前に毎回本人であることを確かめる（`getMail()` が照合する）
  const first = input.ids[0];
  if (!first) return { ok: false, kind: "invalid_request", message: null };
  const probe = await getMail(user, first);
  if (!probe.ok) return probe;
  onProbe?.(probe.value);

  const result = await call("/api/mail/actions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: input.action, ids: input.ids, labelId: input.labelId }),
  }, IDEMPOTENT_ACTIONS.has(input.action));
  if ("ok" in result) return result;
  if (result.status !== 200) return failureOf(result.status, result.json, `操作（${input.action}）`);

  const done = parseMailActionResponse(result.json);
  if (!done) return failureOf(result.status, null, "操作の応答の読み取り");
  // 事後照合: 変更はもう行われているので取り消せないが、黙って成功にはしない（ログに残し、失敗として見せる）
  if (!isMailOwner(done.owner, user.email)) {
    console.error(`[aide-bot] メールAPI: 操作の応答の持ち主が利用者（${user.id}）と一致しない（変更は行われた可能性がある）`);
    return { ok: false, kind: "not_owner", message: "操作の応答の持ち主が一致しませんでした。変更が行われた可能性があります。" };
  }

  // 既読・未読・アーカイブは一覧を捨てずに反映する（本文から戻るたびに取り直しを待たせない。#1389）
  if (isMailListOp(input.action)) {
    patchMailList(user.id, input.action, input.ids);
  } else {
    // 戻す・ゴミ箱は覚えている反映（アーカイブなど）を打ち消す。ラベル・スターは打ち消さない
    if (input.action === "inbox" || input.action === "trash" || input.action === "untrash") forgetMailListOps(user.id, input.ids);
    invalidateMailList(user.id);
  }
  forgetMailBodies(user.id, input.ids);
  return { ok: true, value: done };
}
