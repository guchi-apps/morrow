import { topicCategoryShort, type TopicCategory } from "@/lib/topic-categories";
import { groupDuplicateTopics } from "@/lib/topic-dedupe";

/**
 * 注目のニュースのウィジェット（#1527）に出す記事を選ぶ。**Prismaに触れない純粋な関数だけ**。
 * 形はSwiftの `ios/MorrowWidget/NewsModels.swift` と揃える。
 */

/** 中サイズに出す件数。小はこのうち先頭の2件を使う。 */
export const WIDGET_NEWS_LIMIT = 3;

export type WidgetNewsSource = {
  id: string;
  category: string;
  title: string;
  summary: string;
  sourceName: string;
  importance: number;
  createdAt: Date;
};

export type WidgetNewsItem = {
  /** 代表の記事の `Topic.id`。押すと `/topics#a=<id>` で詳細が開く。 */
  id: string;
  title: string;
  /** 種類の短い名前。 */
  category: string;
  source: string;
  /** 同じ出来事の記事の数（ニュースの画面の「N社が報道」と同じ数え方）。 */
  outlets: number;
};

/**
 * 同じ出来事は1件にまとめ、「重要度 → 報じた社数 → 新しさ」の順に上位を返す。
 * 重要度はまとまりの中の最大値（0＝未判定は最下位）、新しさは初めて取り込んだ時刻。
 * `topics` は仕入れの新しい順で渡す（まとまりの代表がニュースの画面と同じになる）。
 */
export function buildWidgetNews(
  topics: readonly WidgetNewsSource[],
  categories: readonly TopicCategory[],
  limit = WIDGET_NEWS_LIMIT,
): WidgetNewsItem[] {
  return groupDuplicateTopics(topics)
    .map(({ primary, others }) => {
      const members = [primary, ...others];
      return {
        primary,
        outlets: members.length,
        importance: Math.max(...members.map((member) => member.importance)),
        createdAt: Math.max(...members.map((member) => member.createdAt.getTime())),
      };
    })
    .sort((a, b) => b.importance - a.importance || b.outlets - a.outlets || b.createdAt - a.createdAt)
    .slice(0, limit)
    .map(({ primary, outlets }) => ({
      id: primary.id,
      title: primary.title,
      category: topicCategoryShort(categories, primary.category),
      source: primary.sourceName,
      outlets,
    }));
}
