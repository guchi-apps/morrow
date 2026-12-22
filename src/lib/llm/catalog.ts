/**
 * LLMの提供元とモデルの一覧（#1302）。**正はここ1か所**——型・設定の選択肢・費用の換算・代替モデルは
 * すべてここから導く。足す手順は `docs/llm-providers.md`。
 *
 * **Prisma・子プロセスに触れない純粋なモジュール**（クライアントコンポーネントからもimportする）。
 * 実際の呼び出しは `src/lib/llm/runners.ts`（サーバー専用）。
 */

const GPT_ID_PATTERN = /^gpt-(\d+(?:\.\d+)*)-[a-z0-9-]+$/;

export type LlmProviderId = "codex" | "anthropic";

export type LlmProviderDefinition = {
  label: string;
  /**
   * モデルIDから画面に出す版を作る（`gpt-6-astra` → `GPT-6`）。この提供元の形でなければ空。
   * 版を持たない提供元は常に空で、版は `label` に含める。
   */
  versionOf: (id: string) => string;
};

export const LLM_PROVIDERS: Record<LlmProviderId, LlmProviderDefinition> = {
  /** `codex exec`（ChatGPTのサブスク枠）。 */
  codex: {
    label: "Codex CLI",
    versionOf: (id) => {
      const match = GPT_ID_PATTERN.exec(id);
      return match ? `GPT-${match[1]}` : "";
    },
  },
  /** 過去の使用量の記録に残るモデルだけ（#183で呼び出しをやめた。呼び出し経路は無い）。 */
  anthropic: { label: "Anthropic API", versionOf: () => "" },
};

/** USD / 100万トークン。 */
export type ModelPrice = {
  input: number;
  output: number;
  cacheWrite: number;
  cacheRead: number;
  /** 出典が未確認・換算の目安など。画面にも出す。 */
  note?: string;
};

export type ModelDefinition = {
  provider: LlmProviderId;
  /** 画面に出す名前（版を除く愛称）。 */
  label: string;
  /** 設定の画面で選べるモデルなら一言。過去の記録の換算にだけ使うモデルは `null`。 */
  choice: { hint: string } | null;
  /** 単価が分からないモデルは `null`（推測しない）。 */
  price: ModelPrice | null;
  /** アカウントが対応していないと断られた回に、1度だけ代わりに試すモデル（#358）。 */
  fallback?: string;
};

/**
 * 選べるモデルは賢い順に並べる（画面の並びもこの順）。サブスクの利用枠（5時間ローリング＋週次）は
 * モデルが重いほど早く減る。利用可能な名前を確かめるCLIコマンドは無く、`~/.codex/models_cache.json` の
 * `slug` から拾う。
 *
 * 単価の正は StatusHub の `src/lib/ai-app-usage/models.ts`（`MODELS`）で、**ここは写し**
 * （2026-11-15時点。二重管理なので、向こうが直ったらここも直す。Claude 5.5・5.6の行は
 * 2026-12-22にAnthropicの公式の料金ページで確かめた）。Codexはサブスク定額で実際の請求は無く、
 * 金額は公開API価格での換算の目安。`ApiUsage.model` に残る過去のモデルの行は消さない。
 */
export const MODEL_CATALOG = {
  "gpt-6-astra": {
    provider: "codex",
    label: "Astra",
    choice: { hint: "最高性能" },
    price: null,
    fallback: "gpt-5.6-sol",
  },
  "gpt-6-sol": {
    provider: "codex",
    label: "Sol",
    choice: { hint: "バランス" },
    price: { input: 2, output: 10, cacheWrite: 2.5, cacheRead: 0.2, note: "出典未確認" },
    fallback: "gpt-5.6-terra",
  },
  "gpt-6-luna": {
    provider: "codex",
    label: "Luna",
    choice: { hint: "高速" },
    price: { input: 0.1, output: 0.5, cacheWrite: 0.125, cacheRead: 0.01, note: "出典未確認" },
    fallback: "gpt-5.6-luna",
  },
  "gpt-5.6-sol": {
    provider: "codex",
    label: "Sol",
    choice: null,
    price: { input: 4, output: 20, cacheWrite: 4, cacheRead: 0.4, note: "換算の目安" },
  },
  "gpt-5.6-terra": {
    provider: "codex",
    label: "Terra",
    choice: null,
    price: { input: 2, output: 12, cacheWrite: 2, cacheRead: 0.2, note: "換算の目安" },
  },
  "gpt-5.6-luna": {
    provider: "codex",
    label: "Luna",
    choice: null,
    price: { input: 0.2, output: 1.2, cacheWrite: 0.2, cacheRead: 0.02, note: "換算の目安" },
  },
  "claude-fable-5-1": {
    provider: "anthropic",
    label: "Fable 5.1",
    choice: null,
    price: { input: 10, output: 50, cacheWrite: 12.5, cacheRead: 0.25 },
  },
  "claude-opus-5-6": {
    provider: "anthropic",
    label: "Opus 5.6",
    choice: null,
    price: { input: 4, output: 20, cacheWrite: 5, cacheRead: 0.2 },
  },
  "claude-opus-5-5": {
    provider: "anthropic",
    label: "Opus 5.5",
    choice: null,
    price: { input: 4, output: 20, cacheWrite: 5, cacheRead: 0.2 },
  },
  "claude-opus-5": {
    provider: "anthropic",
    label: "Opus 5",
    choice: null,
    price: { input: 5, output: 25, cacheWrite: 6.25, cacheRead: 0.5 },
  },
  "claude-sonnet-5-6": {
    provider: "anthropic",
    label: "Sonnet 5.6",
    choice: null,
    price: { input: 2, output: 10, cacheWrite: 2.5, cacheRead: 0.1 },
  },
  "claude-sonnet-5-5": {
    provider: "anthropic",
    label: "Sonnet 5.5",
    choice: null,
    price: { input: 2, output: 10, cacheWrite: 2.5, cacheRead: 0.1 },
  },
  "claude-sonnet-5": {
    provider: "anthropic",
    label: "Sonnet 5",
    choice: null,
    price: { input: 2, output: 10, cacheWrite: 2.5, cacheRead: 0.2 },
  },
  "claude-haiku-4-5": {
    provider: "anthropic",
    label: "Haiku 4.5",
    choice: null,
    price: { input: 1, output: 5, cacheWrite: 1.25, cacheRead: 0.1 },
  },
} as const satisfies Record<string, ModelDefinition>;

export type ModelId = keyof typeof MODEL_CATALOG;

/** 設定の画面で選べるモデル（`choice` を持つもの）。 */
export type SelectableModelId = {
  [Id in ModelId]: (typeof MODEL_CATALOG)[Id]["choice"] extends null ? never : Id;
}[ModelId];

export const MODEL_IDS = Object.keys(MODEL_CATALOG) as ModelId[];

export function isModelId(value: unknown): value is ModelId {
  return typeof value === "string" && Object.hasOwn(MODEL_CATALOG, value);
}

export function modelDefinition(id: ModelId): ModelDefinition {
  return MODEL_CATALOG[id];
}
