import { recordApiUsage } from "@/lib/usage";

import type { ThreadChoiceRequest } from "./core";

/**
 * TypeSafeのSystem One（Jev）を呼ぶ（#1626）。**サーバー専用。** 形はissue-deckの `src/lib/typesafe/system-one.ts` と同じ
 * （公式SDKは使わず `fetch`）。失敗は例外ではなく null で返し、呼び出し側は直前のテーマの続きにする。
 * `TYPESAFE_API_KEY` が無ければテーマの機能ごと閉じる。`TYPESAFE_BASE_URL` は手元のスタブ用。
 */

const DEFAULT_BASE_URL = "https://api.typesafe.ai";
const MODEL = "jev-latest";
const TIMEOUT_MS = 8_000;

export function threadsEnabled(): boolean {
  return Boolean(process.env.TYPESAFE_API_KEY);
}

export async function askThreadChoice(userId: string, request: ThreadChoiceRequest): Promise<unknown> {
  const apiKey = process.env.TYPESAFE_API_KEY;
  if (!apiKey) return null;
  const base = process.env.TYPESAFE_BASE_URL?.trim().replace(/\/+$/, "") || DEFAULT_BASE_URL;
  try {
    const response = await fetch(`${base}/v1/systemone`, {
      method: "POST",
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({ model: MODEL, ...request }),
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const body = (await response.json()) as { model?: unknown; usage?: { input_tokens?: unknown; output_tokens?: unknown } };
    const count = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : 0);
    await recordApiUsage({
      userId,
      feature: "hermes_thread",
      model: typeof body.model === "string" ? body.model.slice(0, 64) : MODEL,
      usage: { inputTokens: count(body.usage?.input_tokens), outputTokens: count(body.usage?.output_tokens), cacheWriteTokens: 0, cacheReadTokens: 0 },
    });
    return body;
  } catch (error) {
    console.error("[aide-bot] テーマの判定に失敗した", error instanceof Error ? error.message : error);
    return null;
  }
}
