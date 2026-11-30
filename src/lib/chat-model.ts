import { LLM_PROVIDERS, MODEL_CATALOG, MODEL_IDS, isModelId, modelDefinition, type SelectableModelId } from "@/lib/llm/catalog";

/**
 * 用途ごとに使うモデル（#128。相談は#574で廃止し、いまは通知・お知らせ・ニュースの生成が使う）。
 * 選べるモデルそのものの正は `src/lib/llm/catalog.ts`（#1302）。
 *
 * **このモジュールはクライアントコンポーネントからもimportする。** 設定の画面がモデルを
 * 選ぶため、PrismaやLLMの呼び出しに触れるものをここへ持ち込まないこと
 * （`src/lib/usage.ts` や `src/lib/app-version.ts` をサーバー専用に保っているのと同じ理由で、
 * 引き込んだものがそのままクライアントバンドルへ入る）。
 *
 * Cookieの読み書きもここには置かない。`next/headers` はサーバー専用で、import した時点で
 * クライアント側のビルドが落ちる（読み出しは `src/lib/chat-model-server.ts`）。
 */

export type ChatModelId = SelectableModelId;

export type ChatModelOption = {
  id: ChatModelId;
  /** 画面に出す名前。 */
  label: string;
  /** 画面に出す一言。 */
  hint: string;
};

export const CHAT_MODELS: ChatModelOption[] = MODEL_IDS.flatMap((id) => {
  const { label, choice } = MODEL_CATALOG[id];
  return choice ? [{ id: id as ChatModelId, label, hint: choice.hint }] : [];
});

/**
 * モデルIDから画面に出す版を作る（`gpt-6-astra` → `GPT-6`）。表示用の版を別に持たず、実際に保存・
 * 提供元へ渡すIDから導くので、IDを変えれば表示も同時に変わる（#633）。形が合わなければ空。
 */
export function modelVersionOf(id: string): string {
  return Object.values(LLM_PROVIDERS)
    .map((provider) => provider.versionOf(id))
    .find((version) => version !== "") ?? "";
}

/** 版と愛称を合わせた名前（`GPT-6 Astra`）。版が読めないIDは愛称（一覧に無ければID）だけ。 */
export function modelDisplayName(id: string): string {
  const version = modelVersionOf(id);
  const label = isModelId(id) ? modelDefinition(id).label : id;
  return version ? `${version} ${label}` : label;
}

/**
 * モデルを選べる用途（#349）。**正はここ**——画面・保存・各呼び出しが同じ表を引く。
 *
 * 以前は相談だけがCookieで選べ、残りは定数で固定だった。設定の値を読むのが
 * cronや返答後の後始末（Cookieの届かない経路）でもあるので、保存は利用者ごとのDB
 * （`User.modelSettings`）へ持つ。用途を足したら `MODEL_USES`・`MODEL_USE_META`・`DEFAULT_MODELS`
 * の3つを揃える（型で漏れは落ちる）。
 */
export type ModelUse = "topic" | "mail" | "mail_suggest";

export const MODEL_USES: readonly ModelUse[] = ["topic", "mail", "mail_suggest"];

export type ModelUseGroup = "background";

export const MODEL_USE_GROUP_LABELS: Record<ModelUseGroup, string> = {
  background: "バックグラウンド",
};

export const MODEL_USE_META: Record<ModelUse, { group: ModelUseGroup; label: string; hint: string }> = {
  topic: { group: "background", label: "ニュースの仕入れ", hint: "ウェブ検索でニュース収集（重い）" },
  mail: { group: "background", label: "メールの判定", hint: "新着メールが必要かを判定（#683）" },
  mail_suggest: { group: "background", label: "メールの分析", hint: "開いたメールの要約と処理の候補を推論（#689・#766）" },
};

/**
 * 何も選んでいない用途のモデル。従来の役割に合わせてある（5.6のSol→Astra、Terra→Sol、Luna→Luna）。
 *
 * 変えると、設定を触っていない利用者の返答が黙って変わる。
 */
export const DEFAULT_MODELS: Record<ModelUse, ChatModelId> = {
  topic: "gpt-6-luna",
  mail: "gpt-6-luna",
  mail_suggest: "gpt-6-sol",
};

export function isChatModelId(value: unknown): value is ChatModelId {
  return CHAT_MODELS.some((model) => model.id === value);
}

/**
 * 保存してある値（`User.modelSettings`）を、全用途ぶんのモデルへ均す。
 *
 * 知らない用途・知らないモデル名（GPT-5.6系や書き換えられた値）は既定へ落とす。存在しない名前を
 * 提供元へ渡すと、相談を含むすべての生成が失敗するため。
 */
export function resolveModelSettings(stored: unknown): Record<ModelUse, ChatModelId> {
  const record =
    typeof stored === "object" && stored !== null && !Array.isArray(stored)
      ? (stored as Record<string, unknown>)
      : {};

  const resolved = { ...DEFAULT_MODELS };
  for (const use of MODEL_USES) {
    const value = record[use];
    if (isChatModelId(value)) resolved[use] = value;
  }

  return resolved;
}

/** 変更を保存済みの値へ重ねる。既定と同じ値は持たず、既定を後から変えても追従できるようにする。 */
export function mergeModelSettings(stored: unknown, changes: Partial<Record<ModelUse, ChatModelId>>) {
  const current =
    typeof stored === "object" && stored !== null && !Array.isArray(stored)
      ? (stored as Record<string, unknown>)
      : {};

  const next: Record<string, ChatModelId> = {};
  for (const use of MODEL_USES) {
    const value = use in changes ? changes[use] : current[use];
    if (isChatModelId(value) && value !== DEFAULT_MODELS[use]) next[use] = value;
  }

  return next;
}
