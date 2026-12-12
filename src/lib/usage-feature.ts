/**
 * 使用量（`ApiUsage`）の「どの機能の呼び出しか」（#297）。
 *
 * **Prismaを引き込まない純粋なモジュール。** 対応表そのものをテストから読めるようにするため、
 * `@/lib/usage`（DBに触れる）とは別に置いてある。
 *
 * モデル名から機能を割り出す形は採らなかった。相談のモデルは設定の画面から選べる（Sol・Terra・
 * Luna）ため、お知らせ選定・ニュース（Luna）、要約・自宅の取り込み（Terra）、朝の見通し（Sol）と
 * 同じ名前が別の機能として現れる。**機能を足したら、ここへ足して呼び出し側の
 * `recordApiUsage()` に渡すこと**（渡し忘れは型で落ちる）。
 */

export type UsageFeature =
  | "chat"
  | "compact"
  | "briefing"
  | "notice"
  | "topic"
  | "home_profile"
  | "memory"
  | "proactive"
  | "mail"
  | "mail_suggest"
  | "mail_summary"
  | "mail_chat"
  | "mail_chat_query"
  | "mail_learn"
  | "mail_list_summary"
  | "mail_search_query"
  | "mail_search_rank"
  | "hermes_chat"
  | "hermes_title"
  | "hermes_worknote"
  | "hermes_web_task"
  | "hermes_thread";

/** 使用量APIに出す機能名（ops-dashboardの画面にそのまま載る）。 */
export const USAGE_FEATURE_LABELS: Record<UsageFeature, string> = {
  chat: "チャット",
  compact: "会話の要約",
  briefing: "朝の見通し",
  notice: "お知らせの選定",
  topic: "ニュースの仕入れ",
  home_profile: "自宅情報の取り込み",
  memory: "継続記憶（候補の抽出・Notion照合）",
  proactive: "先回りの提案",
  mail: "メールの判定",
  mail_suggest: "メールの分析（要約・提案）",
  mail_summary: "メールの要約（#766で分析へ統合する前の記録）",
  mail_chat: "メールへの指示",
  mail_chat_query: "チャットのメール検索条件づくり（#1151で廃止する前の記録）",
  mail_learn: "メール通知の学習",
  mail_list_summary: "メール一覧の要約",
  mail_search_query: "メール検索の条件づくり",
  mail_search_rank: "メール検索の並べ替え",
  hermes_chat: "Hermesのチャット",
  hermes_title: "会話の題名（要約）",
  hermes_worknote: "会話の作業メモ（要約）",
  hermes_web_task: "ウェブを読む作業役",
  hermes_thread: "会話のテーマ分け",
};

/**
 * 機能が分からない行の名前。
 *
 * `feature` 列を足す前の記録（空文字）と、対応表に無い値（機能を消した後に残った行）が入る。
 * 捨てると合計が黙って少なくなるので、名前を付けて残す。
 */
export const UNKNOWN_FEATURE_LABEL = "その他（機能の記録なし）";

/** 表に出す並び順（この順に並べ、その他は末尾）。 */
const FEATURE_ORDER = Object.keys(USAGE_FEATURE_LABELS);

export function usageFeatureLabel(feature: string): string {
  return Object.hasOwn(USAGE_FEATURE_LABELS, feature)
    ? USAGE_FEATURE_LABELS[feature as UsageFeature]
    : UNKNOWN_FEATURE_LABEL;
}

/** 表の並び順の位置。対応表に無いものは末尾。 */
export function usageFeatureRank(label: string): number {
  const index = FEATURE_ORDER.findIndex(
    (feature) => USAGE_FEATURE_LABELS[feature as UsageFeature] === label,
  );
  return index === -1 ? FEATURE_ORDER.length : index;
}

/**
 * 使用量グラフ（モデル画面。#945）の系列。モデルを選ぶ用途（`ModelUse`）と、Hermesのチャット（#1252）、それ以外（`other`）。
 *
 * 記録の機能名（`feature`）と選択カードの用途は一対一ではない（学習・一覧要約は「メールの判定」のモデルで
 * 動くなど）。**機能を足したらここも足す**（`Record<UsageFeature, …>` なので漏れは型で落ちる）。
 * 表に無い値（機能を消した後の行・空文字）は `usageBucketOf()` が `other` に入れる。
 */
export type UsageBucket = "topic" | "mail" | "mail_suggest" | "hermes_chat" | "other";

export const USAGE_FEATURE_BUCKETS: Record<UsageFeature, UsageBucket> = {
  chat: "other",
  compact: "other",
  briefing: "other",
  notice: "other",
  topic: "topic",
  home_profile: "other",
  memory: "other",
  proactive: "other",
  mail: "mail",
  mail_suggest: "mail_suggest",
  mail_summary: "mail_suggest",
  mail_chat: "mail_suggest",
  mail_chat_query: "mail",
  mail_learn: "mail",
  mail_list_summary: "mail",
  mail_search_query: "mail",
  mail_search_rank: "mail",
  hermes_chat: "hermes_chat",
  hermes_title: "hermes_chat",
  hermes_worknote: "hermes_chat",
  hermes_web_task: "hermes_chat",
  hermes_thread: "hermes_chat",
};

export function usageBucketOf(feature: string): UsageBucket {
  return Object.hasOwn(USAGE_FEATURE_BUCKETS, feature) ? USAGE_FEATURE_BUCKETS[feature as UsageFeature] : "other";
}
