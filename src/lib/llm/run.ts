import type { ModelId } from "@/lib/llm/catalog";
import { runLlm } from "@/lib/llm/runners";
import { throwIfLlmFailed, type LlmMcpServer, type LlmResult } from "@/lib/llm/types";
import { recordApiUsage } from "@/lib/usage";
import type { UsageFeature } from "@/lib/usage-feature";

/**
 * LLMを1回呼び、使った量を残し、打ち切り・失敗を例外にして返す（#229）。**サーバー専用。**
 *
 * **利用者からの割り込みが無い経路の共通の入口**（ニュースの仕入れ・メールの判定や分析など）。
 * 新しい経路もここを通す——使用量の記録の書き忘れを塞ぐ。
 *
 * - **使用量は失敗より先に残す。** 失敗した回でも消費量が届いていれば量は使い終わっている。
 *   消費量が分からない回（`usage` がnull。中断・起動失敗）は何も残さない
 * - 記録するモデル名は依頼した方（代わりのモデルでやり直した回も同じ。#358）
 * - 失敗は投げる。どう扱うかは経路ごとに違うので呼び出し元で決める
 * - 上限は `timeoutMs` から `AbortSignal.timeout()` を作って渡す。プロンプトの文面には触れない
 *   （1文字でも変わると提供元側のキャッシュが一度外れる）
 */
export async function runLlmRecorded(params: {
  userId: string;
  feature: UsageFeature;
  /** 失敗の文言の主語（「メールの判定」など）。 */
  label: string;
  model: ModelId;
  prompt: string;
  timeoutMs: number;
  webSearch?: boolean;
  mcpServers?: LlmMcpServer[];
}): Promise<LlmResult> {
  const { userId, feature, label, model, prompt, timeoutMs, webSearch, mcpServers } = params;

  const result = await runLlm({
    model,
    prompt,
    signal: AbortSignal.timeout(timeoutMs),
    webSearch,
    mcpServers,
  });

  if (result.usage) await recordApiUsage({ userId, feature, model, usage: result.usage });
  throwIfLlmFailed(result, label, timeoutMs);

  return result;
}
