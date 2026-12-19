import {
  AIDE_ACTION_TIMEOUT_MS,
  CONNECT_TIMEOUT_MS,
  type AideActionBody,
  type AideLoginStartBody,
  HISTORY_DEFAULT_LIMIT,
  HISTORY_MAX_LIMIT,
  type ApprovalChoice,
  type ClarifyAnswer,
  type BridgeEvent,
  type HealthBody,
  type ProfileBody,
  type HistoryBody,
  type HistoryMessage,
  type SessionListBody,
  type SessionSummary,
  SESSION_LIST_MAX_LIMIT,
  isPathSafeSessionId,
  type TurnRequestBody,
} from "./contract.ts";
import { parseBridgeWebTaskResult, parseWorkerReply, type BridgeWebTaskBody, type BridgeWebTaskResult, type WorkerReply } from "../web-task/core.ts";
import { readBridgeEvents } from "./sse.ts";
import { AIDE_LOGIN_FLOW_ID_PATTERN, isAideHealth, isSafeAuthUrl } from "./aide-health.ts";
import {
  parseMemoryEntriesBody,
  parsePendingMemoriesBody,
  type MemoryEntry,
  type MemoryTarget,
  type PendingMemory,
} from "./memory-core.ts";
import {
  parseInstalledSkillContent,
  parseInstalledSkillsBody,
  parsePendingSkillsBody,
  PENDING_ID_PATTERN,
  SKILL_NAME_PATTERN,
  type InstalledSkill,
  type InstalledSkillContent,
  type PendingSkill,
} from "./skill-core.ts";

/**
 * Hermesブリッジのクライアント本体（#737。設定の読み出しは `client.ts`）。
 *
 * 「取得できなかった」と「無い」を混ぜない（#214）。失敗は `HermesError.kind` で次のように区別して画面へ渡す:
 *
 * | kind | 意味 | 画面 |
 * |---|---|---|
 * | `unreachable` | 接続失敗・5秒のタイムアウト・tailscale serveの502/504（ブリッジ停止） | Hermesに届きません（DeskMiniが止まっている可能性） |
 * | `hermes_down` | ブリッジが503（Hermesへ繋がらない） | Hermesが応答しません |
 * | `feature_disabled` | ブリッジが503でこの機能が未設定（スキル・記憶。#1225） | ブリッジの設定が必要 |
 * | `rejected` | 401/403 | 接続の設定に問題があります（ログに残す） |
 * | `not_configured` | 宛先URL・トークンが未設定 | 同上 |
 * | `no_session` | 続きのセッションが無い | 会話が見つかりません |
 * | `session_busy` / `bridge_busy` | 同時実行の上限 | 少し待ってから |
 * | `login_rejected` / `login_failed` | AIDEの再ログインで貼り付けたURLが受け付けられない・完了しない（#1240） | もう一度ログインから |
 *
 * 「応答はあるが会話が無い（200で空）」は失敗ではない（呼び出し側の通常の空表示）。
 */

export type HermesErrorKind =
  | "unreachable"
  | "hermes_down"
  | "feature_disabled"
  | "rejected"
  | "not_configured"
  | "no_session"
  | "session_busy"
  | "bridge_busy"
  | "turn_not_found"
  | "skill_not_found"
  | "skill_rejected"
  | "memory_not_found"
  | "memory_rejected"
  | "login_rejected"
  | "login_failed"
  | "bad_request"
  | "bridge_outdated"
  | "bad_response";

export class HermesError extends Error {
  readonly kind: HermesErrorKind;

  constructor(kind: HermesErrorKind, message: string) {
    super(message);
    this.kind = kind;
    this.name = "HermesError";
  }
}

export interface HermesClientConfig {
  /** `HERMES_BRIDGE_URL`。未設定なら null。 */
  baseUrl: string | null;
  /** `MORROW_HERMES_BRIDGE_TOKEN`。未設定なら null。 */
  token: string | null;
  fetchImpl?: typeof fetch;
  connectTimeoutMs?: number;
}

const ERROR_KINDS: ReadonlySet<string> = new Set(["no_session", "session_busy", "bridge_busy", "turn_not_found", "skill_not_found", "skill_rejected", "memory_not_found", "memory_rejected", "login_rejected", "login_failed", "bad_request"]);

/** 応答の状態とブリッジの `{ error }` から、失敗の種類を決める。 */
export function classifyFailure(status: number, reason: string | undefined): HermesError {
  if (status === 401 || status === 403) return new HermesError("rejected", `ブリッジに拒否された（HTTP ${status}）`);
  if (status === 502 || status === 504) return new HermesError("unreachable", `ブリッジに届かない（HTTP ${status}）`);
  if (status === 503) {
    if (reason === "hermes_down") return new HermesError("hermes_down", "Hermesが応答しない");
    if (reason === "feature_disabled") return new HermesError("feature_disabled", "ブリッジでこの機能が設定されていない（HTTP 503）");
    return new HermesError("unreachable", "ブリッジが一時的に使えない（HTTP 503）");
  }
  if (reason && ERROR_KINDS.has(reason)) return new HermesError(reason as HermesErrorKind, `ブリッジの応答: ${reason}`);
  // ブリッジが知らない経路へは 404 `not_found` を返す。Morrowだけが新しいAPIを呼んでいる＝subpcのブリッジが古い（#1145・#1175）
  if (status === 404 && reason === "not_found") return new HermesError("bridge_outdated", "ブリッジにこのAPIが無い（HTTP 404。ブリッジが古い）");
  return new HermesError("bad_response", `ブリッジの応答が不正（HTTP ${status}）`);
}

async function failureOf(response: Response): Promise<HermesError> {
  let reason: string | undefined;
  try {
    const body: unknown = await response.json();
    if (typeof body === "object" && body !== null && typeof (body as { error?: unknown }).error === "string") {
      reason = (body as { error: string }).error;
    }
  } catch {
    // 本文が無い・JSONではない（tailscale serveの502など）
  }
  return classifyFailure(response.status, reason);
}

/** `/health` を待つ上限（ブリッジの `mcp.servers.test` の上限15秒＋余裕）。 */
const AIDE_HEALTH_TIMEOUT_MS = 20 * 1000;

/** 指示文の更新時刻を待つ上限（#1758）。ファイルの時刻を読むだけなので短い。 */
const PROFILE_TIMEOUT_MS = 3 * 1000;

/** ウェブの読み取り1回を待つ上限（ブリッジのページ取得30秒＋作業役90秒＋余裕。#1574）。 */
const WEB_TASK_TIMEOUT_MS = 150 * 1000;

export type AideHealthResult = NonNullable<AideActionBody["aide"]> | null;

function parseAideActionBody(body: unknown): AideHealthResult {
  if (typeof body !== "object" || body === null) throw new HermesError("bad_response", "ブリッジのAIDE操作の応答が不正");
  const aide = (body as { aide?: unknown }).aide;
  return isAideHealth(aide) ? aide : null;
}

function isHistoryMessage(value: unknown): value is HistoryMessage {
  if (typeof value !== "object" || value === null) return false;
  const message = value as Record<string, unknown>;
  if (message.role !== "user" && message.role !== "assistant") return false;
  if (typeof message.text !== "string") return false;
  if (message.at !== null && (typeof message.at !== "number" || !Number.isFinite(message.at))) return false;
  if (message.tools !== undefined && (!Array.isArray(message.tools) || !message.tools.every((tool) => typeof tool === "string"))) {
    return false;
  }
  return true;
}

/**
 * 履歴の応答の形を確かめ、知っている項目だけで組み直す（ブリッジが項目を増やしても画面へ素通しにしない）。
 * 1件でも形が違えば null（応答全体を `bad_response` にする）。
 */
export function parseHistoryBody(body: unknown, sessionId: string): HistoryBody | null {
  if (typeof body !== "object" || body === null) return null;
  const value = body as Record<string, unknown>;
  if (value.sessionId !== sessionId) return null;
  if (value.title !== null && typeof value.title !== "string") return null;
  if (typeof value.hasMore !== "boolean" || !Array.isArray(value.messages)) return null;
  if (!value.messages.every(isHistoryMessage)) return null;
  return {
    sessionId,
    title: value.title,
    hasMore: value.hasMore,
    messages: value.messages.map(({ role, text, at, tools }) => ({ role, text, at, ...(tools ? { tools: [...tools] } : {}) })),
  };
}

/** 会話の一覧の応答の形を確かめ、知っている項目だけで組み直す（#1156）。1件でも違えば null。 */
export function parseSessionList(body: unknown): SessionListBody | null {
  if (typeof body !== "object" || body === null) return null;
  const list = (body as { sessions?: unknown }).sessions;
  if (!Array.isArray(list)) return null;
  const sessions: SessionSummary[] = [];
  for (const item of list) {
    if (typeof item !== "object" || item === null) return null;
    const row = item as Record<string, unknown>;
    if (typeof row.sessionId !== "string" || !isPathSafeSessionId(row.sessionId)) return null;
    if (row.title !== null && typeof row.title !== "string") return null;
    if (row.lastActiveAt !== null && (typeof row.lastActiveAt !== "number" || !Number.isFinite(row.lastActiveAt))) return null;
    if (typeof row.messageCount !== "number" || !Number.isFinite(row.messageCount)) return null;
    sessions.push({
      sessionId: row.sessionId,
      title: row.title,
      lastActiveAt: row.lastActiveAt,
      messageCount: Math.max(0, Math.trunc(row.messageCount)),
    });
  }
  return { sessions };
}

export function createHermesClient(config: HermesClientConfig) {
  const doFetch = config.fetchImpl ?? fetch;
  const connectTimeoutMs = config.connectTimeoutMs ?? CONNECT_TIMEOUT_MS;
  // `/health` はブリッジがAIDEへ繋いで確かめてから答えうるので、既定では長めに待つ（#1240）
  const healthTimeoutMs = config.connectTimeoutMs ?? AIDE_HEALTH_TIMEOUT_MS;

  /**
   * 接続（ヘッダーが届くまで）に5秒。本文のストリームには掛けない。
   * ブリッジが応答の前にHermesを待つ口（AIDEの確認・再接続。#1240）だけ `timeoutMs` で延ばす。
   */
  async function request(
    path: string,
    init: { method: "GET" | "POST" | "PUT" | "DELETE"; body?: unknown; signal?: AbortSignal; timeoutMs?: number },
  ): Promise<Response> {
    if (!config.baseUrl || !config.token) {
      throw new HermesError("not_configured", "HERMES_BRIDGE_URL または MORROW_HERMES_BRIDGE_TOKEN が未設定");
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), init.timeoutMs ?? connectTimeoutMs);
    const onCallerAbort = () => controller.abort();
    init.signal?.addEventListener("abort", onCallerAbort, { once: true });
    try {
      const response = await doFetch(new URL(path, config.baseUrl), {
        method: init.method,
        headers: {
          authorization: `Bearer ${config.token}`,
          accept: init.method === "POST" && path === "/turns" ? "text/event-stream" : "application/json",
          ...(init.body !== undefined ? { "content-type": "application/json" } : {}),
        },
        body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
        cache: "no-store",
        signal: controller.signal,
      });
      return response;
    } catch (error) {
      if (init.signal?.aborted) throw error; // 呼び出し側の中止はそのまま
      throw new HermesError("unreachable", error instanceof Error && error.name === "AbortError" ? "ブリッジへの接続がタイムアウトした" : "ブリッジへ接続できない");
    } finally {
      clearTimeout(timer);
    }
  }

  async function fetchPendingSkills(diff: string, signal?: AbortSignal): Promise<PendingSkill[]> {
    const response = await request(`/skills/pending?diff=${diff}`, { method: "GET", signal });
    if (!response.ok) throw await failureOf(response);
    const parsed = parsePendingSkillsBody(await response.json().catch(() => null));
    if (!parsed) throw new HermesError("bad_response", "ブリッジのスキル一覧の形が不正");
    return parsed.pending;
  }

  return {
    async health(signal?: AbortSignal): Promise<HealthBody> {
      // AIDEの状態を確かめる回は、ブリッジが実際にAIDEへ繋いでから答える（#1240。実測0.6秒・上限はブリッジ側で15秒）
      const response = await request("/health", { method: "GET", signal, timeoutMs: healthTimeoutMs });
      if (!response.ok) throw await failureOf(response);
      const body: unknown = await response.json().catch(() => null);
      if (
        typeof body !== "object" ||
        body === null ||
        (body as HealthBody).bridge !== "ok" ||
        !["ok", "down"].includes((body as HealthBody).hermes)
      ) {
        throw new HermesError("bad_response", "ブリッジの/healthの形が不正");
      }
      return body as HealthBody;
    },

    /** 指示文の更新時刻（#1758）。送信の前に呼ぶので短く打ち切る。古いブリッジは404で失敗する。 */
    async profile(signal?: AbortSignal): Promise<ProfileBody> {
      const response = await request("/profile", { method: "GET", signal, timeoutMs: PROFILE_TIMEOUT_MS });
      if (!response.ok) throw await failureOf(response);
      const body: unknown = await response.json().catch(() => null);
      const at = (body as ProfileBody | null)?.instructionsUpdatedAt;
      if (at !== null && typeof at !== "number") throw new HermesError("bad_response", "ブリッジの/profileの形が不正");
      return { instructionsUpdatedAt: at };
    },

    /** ウェブのページを作業役に読ませる（#1574）。終わるまで待つ（最大150秒）。 */
    async runWebTask(body: BridgeWebTaskBody, signal?: AbortSignal): Promise<BridgeWebTaskResult> {
      const response = await request("/web-tasks", { method: "POST", body, signal, timeoutMs: WEB_TASK_TIMEOUT_MS });
      if (!response.ok) throw await failureOf(response);
      const parsed = parseBridgeWebTaskResult(await response.json().catch(() => null));
      if (!parsed) throw new HermesError("bad_response", "ブリッジのウェブ読み取りの応答が不正");
      return parsed;
    },

    /** 作業役の答えを読み直す（#1574。MorrowのDBには持たない）。消えていれば `no_session`。 */
    async webTaskAnswer(workerSessionId: string, signal?: AbortSignal): Promise<WorkerReply> {
      if (!isPathSafeSessionId(workerSessionId)) throw new HermesError("bad_request", "セッションidの形が正しくない");
      const response = await request(`/web-tasks/${encodeURIComponent(workerSessionId)}`, { method: "GET", signal });
      if (!response.ok) throw await failureOf(response);
      const body = await response.json().catch(() => null);
      if (body === null) throw new HermesError("bad_response", "ブリッジの答えの形が不正");
      return parseWorkerReply(JSON.stringify(body));
    },

    /** AIDEのMCPを張り直す（#1240。Hermesの `reload.mcp`）。張り直した後の状態を返す（判定できなければ null）。 */
    async reconnectAide(signal?: AbortSignal): Promise<AideHealthResult> {
      const response = await request("/aide/reconnect", { method: "POST", body: {}, signal, timeoutMs: AIDE_ACTION_TIMEOUT_MS });
      if (!response.ok) throw await failureOf(response);
      return parseAideActionBody(await response.json().catch(() => null));
    },

    /** AIDEへの再ログインを始める（#1240）。認可URLは https のものだけ通す。 */
    async startAideLogin(signal?: AbortSignal): Promise<AideLoginStartBody> {
      const response = await request("/aide/login/start", { method: "POST", body: {}, signal, timeoutMs: AIDE_ACTION_TIMEOUT_MS });
      if (!response.ok) throw await failureOf(response);
      const body: unknown = await response.json().catch(() => null);
      const { flowId, authUrl } = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
      if (typeof flowId !== "string" || !AIDE_LOGIN_FLOW_ID_PATTERN.test(flowId) || !isSafeAuthUrl(authUrl)) {
        throw new HermesError("bad_response", "ブリッジのログイン開始の応答が不正");
      }
      return { flowId, authUrl };
    },

    /** 始めたログインを取り消す（#1240）。Hermesが始める前のトークンへ戻す。 */
    async cancelAideLogin(flowId: string, signal?: AbortSignal): Promise<void> {
      if (!AIDE_LOGIN_FLOW_ID_PATTERN.test(flowId)) throw new HermesError("bad_request", "流れのidの形が正しくない");
      const response = await request("/aide/login/cancel", { method: "POST", body: { flowId }, signal, timeoutMs: AIDE_ACTION_TIMEOUT_MS });
      if (!response.ok) throw await failureOf(response);
    },

    /** 貼り付けたURLを渡してログインを終える（#1240）。URLの検証はブリッジが行う。 */
    async completeAideLogin(flowId: string, callbackUrl: string, signal?: AbortSignal): Promise<AideHealthResult> {
      if (!AIDE_LOGIN_FLOW_ID_PATTERN.test(flowId)) throw new HermesError("bad_request", "流れのidの形が正しくない");
      const response = await request("/aide/login/complete", {
        method: "POST",
        body: { flowId, callbackUrl },
        signal,
        timeoutMs: AIDE_ACTION_TIMEOUT_MS,
      });
      if (!response.ok) throw await failureOf(response);
      return parseAideActionBody(await response.json().catch(() => null));
    },

    /**
     * ターンを始め、イベントを順に返す。接続・認証・同時実行の失敗は、最初のイベントを返す前に投げる。
     * `signal` を中止するとブリッジが気付いて実行中のターンを中断する。
     */
    async startTurn(body: TurnRequestBody, signal?: AbortSignal): Promise<AsyncGenerator<BridgeEvent>> {
      const response = await request("/turns", { method: "POST", body, signal });
      if (!response.ok) throw await failureOf(response);
      if (!response.body) throw new HermesError("bad_response", "ブリッジの応答に本文が無い");
      return readBridgeEvents(response.body);
    },

    /**
     * 会話の履歴（#752）。直近 `limit` 件（既定50・上限100）を古い順で返す。**受け取って表示するだけで、保存しない。**
     * 会話が無い・Morrowのセッションではない場合は `no_session`。
     */
    async history(sessionId: string, options: { limit?: number; before?: number; signal?: AbortSignal } = {}): Promise<HistoryBody> {
      const limit = Math.min(HISTORY_MAX_LIMIT, Math.max(1, Math.trunc(options.limit ?? HISTORY_DEFAULT_LIMIT)));
      // `before`（#1614）を知らない古いブリッジは無視して直近を返すので、呼び出し側でも時刻で絞る
      const before = options.before === undefined ? "" : `&before=${Math.trunc(options.before)}`;
      const response = await request(`/sessions/${encodeURIComponent(sessionId)}/messages?limit=${limit}${before}`, {
        method: "GET",
        signal: options.signal,
      });
      if (!response.ok) throw await failureOf(response);
      const parsed = parseHistoryBody(await response.json().catch(() => null), sessionId);
      if (!parsed) throw new HermesError("bad_response", "ブリッジの履歴の形が不正");
      return parsed;
    },

    /**
     * 会話の一覧（#1156）。渡したid（呼び出し側が `HermesSession` で先に絞った自分のもの。最大100）の題名・最終更新・件数を、
     * 最近動いた順で返す。Morrowのセッションでないid・消えたidは含まれない。
     */
    async listSessions(ids: string[], options: { signal?: AbortSignal } = {}): Promise<SessionSummary[]> {
      const wanted = ids.slice(0, SESSION_LIST_MAX_LIMIT);
      if (wanted.length === 0) return [];
      const response = await request(`/sessions?ids=${wanted.map(encodeURIComponent).join(",")}`, { method: "GET", signal: options.signal });
      if (!response.ok) throw await failureOf(response);
      const parsed = parseSessionList(await response.json().catch(() => null));
      if (!parsed) throw new HermesError("bad_response", "ブリッジの会話一覧の形が不正");
      return parsed.sessions;
    },

    /**
     * 会話の題名を書き換える（#1347。会話全体の要約）。Morrowのセッションでないid・消えたidは `no_session`。
     * 古いブリッジ（この口が無い）は `bridge_outdated`。
     */
    async setSessionTitle(sessionId: string, title: string, options: { signal?: AbortSignal } = {}): Promise<void> {
      if (!isPathSafeSessionId(sessionId)) throw new HermesError("bad_request", "セッションidの形が正しくない");
      const response = await request(`/sessions/${encodeURIComponent(sessionId)}/title`, { method: "PUT", body: { title }, signal: options.signal });
      if (!response.ok) throw await failureOf(response);
    },

    /**
     * 承認待ちのスキル（#1154）。古い順。ブリッジが期限切れ（7日）を消してから返す。
     * 差分は取らせない（保留ごとにHermesのセッションを作らせない。#1362・#1368。古いブリッジは無視して差分を付ける）。
     */
    async pendingSkills(signal?: AbortSignal): Promise<PendingSkill[]> {
      return fetchPendingSkills("0", signal);
    },

    /**
     * 承認待ち1件を差分つきで読む（#1368。カードで差分を開いたときだけ）。保留が無ければ null。
     * 古いブリッジは全件の差分を取るが、応答の形は同じ。
     */
    async pendingSkill(id: string, signal?: AbortSignal): Promise<PendingSkill | null> {
      if (!PENDING_ID_PATTERN.test(id)) throw new HermesError("bad_request", "保留のidの形が正しくない");
      return (await fetchPendingSkills(id, signal)).find((skill) => skill.id === id) ?? null;
    },

    /** 承認（Hermesが保留を実際のスキルとして書く）。`skill_not_found`＝保留が無い、`skill_rejected`＝適用されなかった。 */
    async approveSkill(id: string, signal?: AbortSignal): Promise<void> {
      if (!PENDING_ID_PATTERN.test(id)) throw new HermesError("bad_request", "保留のidの形が正しくない");
      const response = await request(`/skills/pending/${id}/approve`, { method: "POST", body: {}, signal });
      if (!response.ok) throw await failureOf(response);
    },

    async discardSkill(id: string, signal?: AbortSignal): Promise<void> {
      if (!PENDING_ID_PATTERN.test(id)) throw new HermesError("bad_request", "保留のidの形が正しくない");
      const response = await request(`/skills/pending/${id}/discard`, { method: "POST", body: {}, signal });
      if (!response.ok) throw await failureOf(response);
    },

    /** 登録済みのスキル（同梱を含む。`bundled` で見分ける）。 */
    async installedSkills(signal?: AbortSignal): Promise<InstalledSkill[]> {
      const response = await request("/skills/installed", { method: "GET", signal });
      if (!response.ok) throw await failureOf(response);
      const parsed = parseInstalledSkillsBody(await response.json().catch(() => null));
      if (!parsed) throw new HermesError("bad_response", "ブリッジのスキル一覧の形が不正");
      return parsed.skills;
    },

    /** 登録済みスキル1件の本文（#1742）。古いブリッジは `bridge_outdated`。 */
    async installedSkillContent(name: string, signal?: AbortSignal): Promise<InstalledSkillContent> {
      if (!SKILL_NAME_PATTERN.test(name)) throw new HermesError("bad_request", "スキル名の形が正しくない");
      const response = await request(`/skills/installed/${encodeURIComponent(name)}`, { method: "GET", signal });
      if (!response.ok) throw await failureOf(response);
      const parsed = parseInstalledSkillContent(await response.json().catch(() => null));
      if (!parsed) throw new HermesError("bad_response", "ブリッジのスキル本文の形が不正");
      return parsed;
    },

    async deleteSkill(name: string, signal?: AbortSignal): Promise<void> {
      if (!SKILL_NAME_PATTERN.test(name)) throw new HermesError("bad_request", "スキル名の形が正しくない");
      const response = await request(`/skills/installed/${encodeURIComponent(name)}`, { method: "DELETE", signal });
      if (!response.ok) throw await failureOf(response);
    },

    /** 承認待ちの記憶（#1155）。古い順。ブリッジが期限切れ（7日）を消してから返す。 */
    async pendingMemories(signal?: AbortSignal): Promise<PendingMemory[]> {
      const response = await request("/memory/pending", { method: "GET", signal });
      if (!response.ok) throw await failureOf(response);
      const parsed = parsePendingMemoriesBody(await response.json().catch(() => null));
      if (!parsed) throw new HermesError("bad_response", "ブリッジの記憶の保留の形が不正");
      return parsed.pending;
    },

    /** 承認（Hermesが保留を実際の記憶へ書く）。`memory_not_found`＝保留が無い、`memory_rejected`＝適用されなかった。 */
    async approveMemory(id: string, signal?: AbortSignal): Promise<void> {
      if (!PENDING_ID_PATTERN.test(id)) throw new HermesError("bad_request", "保留のidの形が正しくない");
      const response = await request(`/memory/pending/${id}/approve`, { method: "POST", body: {}, signal });
      if (!response.ok) throw await failureOf(response);
    },

    async discardMemory(id: string, signal?: AbortSignal): Promise<void> {
      if (!PENDING_ID_PATTERN.test(id)) throw new HermesError("bad_request", "保留のidの形が正しくない");
      const response = await request(`/memory/pending/${id}/discard`, { method: "POST", body: {}, signal });
      if (!response.ok) throw await failureOf(response);
    },

    /** 保存済みの記憶（あなたについての記憶・Hermesのメモ）。 */
    async memoryEntries(signal?: AbortSignal): Promise<MemoryEntry[]> {
      const response = await request("/memory/entries", { method: "GET", signal });
      if (!response.ok) throw await failureOf(response);
      const parsed = parseMemoryEntriesBody(await response.json().catch(() => null));
      if (!parsed) throw new HermesError("bad_response", "ブリッジの記憶一覧の形が不正");
      return parsed.entries;
    },

    /** 1項目の削除。全文が一致した項目だけ消える（`memory_not_found`＝すでに変わった）。 */
    async deleteMemoryEntry(target: MemoryTarget, text: string, signal?: AbortSignal): Promise<void> {
      if (text.trim() === "") throw new HermesError("bad_request", "記憶の本文が空");
      const response = await request("/memory/entries", { method: "DELETE", body: { target, text }, signal });
      if (!response.ok) throw await failureOf(response);
    },

    async answerApproval(turnId: string, requestId: string, choice: ApprovalChoice, signal?: AbortSignal): Promise<void> {
      const response = await request(`/turns/${encodeURIComponent(turnId)}/approval`, {
        method: "POST",
        body: { requestId, choice },
        signal,
      });
      if (!response.ok) throw await failureOf(response);
    },

    /** 選択肢つきの質問への回答（#1150）。`answers` は `{qid: 選択肢 | 選択肢[] | 文 | null}`。形の検証はブリッジでも行う。 */
    async answerClarify(turnId: string, requestId: string, answers: Record<string, ClarifyAnswer>, signal?: AbortSignal): Promise<void> {
      const response = await request(`/turns/${encodeURIComponent(turnId)}/clarify`, {
        method: "POST",
        body: { requestId, answers },
        signal,
      });
      if (!response.ok) throw await failureOf(response);
    },

    async interrupt(turnId: string, signal?: AbortSignal): Promise<void> {
      const response = await request(`/turns/${encodeURIComponent(turnId)}/interrupt`, { method: "POST", body: {}, signal });
      if (!response.ok) throw await failureOf(response);
    },
  };
}

export type HermesClient = ReturnType<typeof createHermesClient>;
