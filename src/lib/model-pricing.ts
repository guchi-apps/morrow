import { MODEL_IDS, isModelId, modelDefinition, type ModelPrice } from "@/lib/llm/catalog";

/**
 * 概算金額の計算（#996）。**Prismaに触れない純粋なモジュール**（クライアントからもimportする）。
 * 単価の正はモデルの一覧（`src/lib/llm/catalog.ts`。#1302）。
 *
 * 金額は公開API価格での**換算の目安**（Codexはサブスク定額で実際の請求は無い）。
 * 単価の無いモデル（`gpt-6-astra` など）は金額を出さず、推測もしない（`null`）。
 */

export type { ModelPrice };

/** 円換算の目安に使う固定レート（為替には連動しない）。 */
export const JPY_PER_USD = 150;

/**
 * モデル名から単価を引く。日付付きのID（`claude-haiku-4-5-20251001`）も同じモデルとして扱うが、
 * 完全一致を先に確かめ、前方一致はいちばん長いIDを採る（`claude-opus-5-5` が `claude-opus-5` に拾われないように）。
 */
export function priceOf(model: string): ModelPrice | null {
  const normalized = model.trim().toLowerCase();
  const key = isModelId(normalized)
    ? normalized
    : MODEL_IDS.filter((id) => normalized.startsWith(`${id}-`) && modelDefinition(id).price !== null).sort(
        (a, b) => b.length - a.length,
      )[0];
  return key ? modelDefinition(key).price : null;
}

export type TokenCounts = {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
};

/** 概算金額（USD）。単価の無いモデルは null。`inputTokens` はキャッシュに載らなかった分（ApiUsageと同じ）。 */
export function estimateCostUsd(model: string, tokens: TokenCounts): number | null {
  const price = priceOf(model);
  if (!price) return null;
  return (
    (tokens.inputTokens * price.input +
      tokens.outputTokens * price.output +
      tokens.cacheReadTokens * price.cacheRead +
      tokens.cacheWriteTokens * price.cacheWrite) /
    1_000_000
  );
}

/** 金額の短い表記（`$0.62`・`$12`）。1ドル未満は小数2桁、極小は `<$0.01`。 */
export function formatUsd(value: number): string {
  if (value <= 0) return "$0";
  if (value < 0.01) return "<$0.01";
  if (value < 10) return `$${value.toFixed(2)}`;
  return `$${Math.round(value)}`;
}

/** 円換算の目安（固定レート）。 */
export function formatJpy(usd: number): string {
  return `約¥${Math.round(usd * JPY_PER_USD).toLocaleString("ja-JP")}`;
}

/** モデルの単価の目安（`$2 / $10`）。単価が無ければ null。 */
export function priceLabel(model: string): string | null {
  const price = priceOf(model);
  if (!price) return null;
  const fmt = (n: number) => `$${n}`;
  return `${fmt(price.input)} / ${fmt(price.output)}`;
}
