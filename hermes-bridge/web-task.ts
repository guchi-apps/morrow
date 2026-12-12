import { SESSION_ID_PATTERN, type BridgeEvent } from "../src/lib/hermes/contract.ts";
import {
  instructionFrom,
  isWebSourceId,
  openableUrl,
  parseWorkerReply,
  workerPrompt,
  type BridgeWebTaskBody,
  type BridgeWebTaskResult,
  type WebSource,
  type WorkerReply,
} from "../src/lib/web-task/core.ts";
import type { HermesLink } from "./hermes-link.ts";
import { HistoryNotFoundError, type HistoryReader } from "./history.ts";
import { openSession, runTurn } from "./turn.ts";
import type { FetchPage } from "./web-fetch.ts";

/**
 * ウェブを読む1回分（#1574）。ページを取得し（コードだけ）、表示文字を**道具を持たない作業役**
 * （別profile・別の `hermes serve`）へ渡して短い答えを受け取る。依頼ごとに新しいセッション。
 */

export interface WebTaskRunner {
  run(body: BridgeWebTaskBody): Promise<BridgeWebTaskResult>;
  /** 作業役のセッションから答えを読み直す。無ければ null。 */
  answer(workerSessionId: string): Promise<WorkerReply | null>;
}

const WORKER_TIMEOUT_MS = 90_000;

export function parseWebTaskBody(body: Record<string, unknown>): BridgeWebTaskBody | null {
  const { sourceId, url, instruction } = body;
  if (sourceId !== undefined) return isWebSourceId(sourceId) && url === undefined ? { sourceId } : null;
  if (typeof url !== "string" || !openableUrl(url)) return null;
  if (instruction !== undefined && typeof instruction !== "string") return null;
  return { url, instruction: instructionFrom(instruction ?? "") };
}

/** 日本時間の日付（`2026-12-12（土）`）。 */
function today(now: Date): string {
  const parts = new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit", weekday: "short" }).format(now);
  return parts.split("/").join("-");
}

export function createWebTaskRunner(options: {
  fetchPage: FetchPage;
  connect: () => Promise<HermesLink>;
  history: HistoryReader;
  /** 段階1の一覧（`web-sources.ts`）。呼ぶたびに読む。 */
  sources: () => readonly WebSource[];
  timeoutMs?: number;
  now?: () => Date;
}): WebTaskRunner {
  const now = options.now ?? (() => new Date());
  const timeoutMs = options.timeoutMs ?? WORKER_TIMEOUT_MS;

  async function askWorker(prompt: string, title: string): Promise<{ result: WorkerReply; sessionId: string; usage?: Record<string, unknown> } | { error: "worker_unavailable" | "worker_tool" | "timeout"; usage?: Record<string, unknown> }> {
    let link: HermesLink;
    try {
      link = await options.connect();
    } catch {
      return { error: "worker_unavailable" };
    }
    try {
      const session = await openSession(link, { text: prompt, title });
      let text: string | null = null;
      let usage: Record<string, unknown> | undefined;
      let failure: "worker_unavailable" | "worker_tool" | "timeout" | null = null;
      let stop: () => void = () => {};
      const stopped = new Promise<void>((resolve) => {
        stop = resolve;
      });
      const handle = runTurn({
        link,
        session,
        text: prompt,
        timeoutMs,
        emit: (event: BridgeEvent) => {
          // 作業役は道具を持たない。道具・承認・質問が出たら設定が違うので、その回は使わない
          if (event.type === "tool.start" || event.type === "approval" || event.type === "clarify") {
            failure = "worker_tool";
            void handle.interrupt().finally(stop);
          } else if (event.type === "message.complete") {
            text = event.data.text;
            usage = event.data.usage as Record<string, unknown> | undefined;
          } else if (event.type === "error") {
            failure ??= event.data.reason === "timeout" ? "timeout" : "worker_unavailable";
          }
        },
      });
      await Promise.race([handle.done, stopped]);
      // `emit` の中で代入するので、型の絞り込みを外して読む
      const failed = failure as "worker_unavailable" | "worker_tool" | "timeout" | null;
      if (failed) return { error: failed, ...(usage ? { usage } : {}) };
      return { result: parseWorkerReply(text), sessionId: session.storedId, ...(usage ? { usage } : {}) };
    } catch {
      return { error: "worker_unavailable" };
    } finally {
      link.close();
    }
  }

  return {
    async run(body) {
      const source = "sourceId" in body ? (options.sources().find((item) => item.id === body.sourceId) ?? null) : null;
      if ("sourceId" in body && !source) return { status: "failed", error: "unknown_source" };
      const url = source ? source.url : "url" in body ? (openableUrl(body.url)?.href ?? null) : null;
      if (!url) return { status: "failed", error: "blocked" };
      const hosts = source ? source.hosts : [new URL(url).hostname];

      const page = await options.fetchPage({ url, hosts });
      if (page.kind === "redirect") return { status: "redirect", redirectUrl: page.url };
      if (page.kind === "failed") return { status: "failed", error: page.reason };

      const fetchedAt = now();
      const question = source ? source.question : ("instruction" in body && body.instruction) || "このページの要点を教えてください。";
      const asked = await askWorker(workerPrompt({ question, pageText: page.text, today: today(fetchedAt) }), `web: ${new URL(page.url).hostname}`);
      if ("error" in asked) return { status: "failed", error: asked.error, ...(asked.usage ? { usage: asked.usage } : {}) };
      return {
        status: asked.result.status,
        answer: asked.result.answer,
        url: page.url,
        fetchedAt: fetchedAt.toISOString(),
        workerSessionId: asked.sessionId,
        ...(asked.usage ? { usage: asked.usage } : {}),
      };
    },

    async answer(workerSessionId) {
      if (!SESSION_ID_PATTERN.test(workerSessionId)) return null;
      try {
        const history = await options.history(workerSessionId, 10);
        const last = [...history.messages].reverse().find((message) => message.role === "assistant" && message.text.trim() !== "");
        return last ? parseWorkerReply(last.text) : null;
      } catch (error) {
        if (error instanceof HistoryNotFoundError) return null;
        throw error;
      }
    },
  };
}
