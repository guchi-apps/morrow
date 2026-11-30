import { runCodexExec } from "@/lib/codex";
import { modelDefinition, type LlmProviderId, type ModelId } from "@/lib/llm/catalog";
import type { LlmRequest, LlmResult } from "@/lib/llm/types";

/**
 * 提供元ごとの呼び出し口（#1302）。**サーバー専用**（子プロセスを引き込む）。
 *
 * 提供元の違いを知るのはここと各アダプターだけ。呼び出し側は `runLlm()`（使用量を残すなら
 * `runLlmRecorded()`）を通し、モデルIDだけを渡す。
 */

export type LlmRunner = (request: LlmRequest) => Promise<LlmResult>;

/** `null` は呼び出し経路の無い提供元。**提供元を足すと、ここに書くまで型で落ちる。** */
export const LLM_RUNNERS: Record<LlmProviderId, LlmRunner | null> = {
  codex: runCodexExec,
  anthropic: null,
};

export async function runLlm(request: LlmRequest & { model: ModelId }): Promise<LlmResult> {
  const { provider } = modelDefinition(request.model);
  const runner = LLM_RUNNERS[provider];
  // 黙って別の提供元へ回さない。
  if (!runner) throw new Error(`提供元 ${provider} の呼び出し経路がありません（モデル: ${request.model}）`);
  return runner(request);
}
