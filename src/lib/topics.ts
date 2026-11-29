import { createHash } from "node:crypto";

import type { Topic } from "@prisma/client";

import { modelFor } from "@/lib/chat-model-server";
import { runCodexRecorded } from "@/lib/codex-run";
import { db } from "@/lib/db";
import { fetchLinkPreview } from "@/lib/link-preview";
import { safeImageUrl } from "@/lib/link-preview-core";
import { safeNoticeUrl } from "@/lib/notice-url";
import { SCHEDULED_PUSH_ALL } from "@/lib/scheduled-push-rule";
import { groupDuplicateTopics, unspokenGroups, type TopicGroup } from "@/lib/topic-dedupe";
import { SECRETARY_INTRO, SECRETARY_VOICE_RULES } from "@/lib/persona";
import { unreadCount } from "@/lib/topic-timeline";
import { listTopicCategories } from "@/lib/topic-category-store";
import { OTHER_CATEGORY_ID, type TopicCategory } from "@/lib/topic-categories";

/**
 * 話題（#144）。**サーバー専用。**
 *
 * 秘書が雑談の話題として振れるように、ニュースをウェブ検索で仕入れて `Topic` に溜める。
 * ダッシュボードの「話題」にはここから新しい数件を出す。**出すときにモデルは呼ばない**——仕入れたときに一度だけ書かせた文を出す
 * だけなので、#93・#101の「黙っている間の費用は0円」はそのまま守られる。
 *
 * ## 仕入れの起点は手動ボタンと、定時のお知らせの直前（#362・#660）。専用のcronは足さない

常駐の仕入れは持たない。画面（ダッシュボード・話題）を開いただけでは仕入れない（#660）。
走るのは、話題画面の「最近の記事を取得する」ボタン（`refreshTopicsNow()`）と、定時のお知らせ・
定時のお知らせの直前（`refreshTopicsForSchedule()`）だけ。

## 検索は `codex --search exec`（ChatGPTのサブスク枠）
 *
 * 新しいAPIキーも依存パッケージも増えない（Issue #144）。実測（サブPC・`codex-cli 0.152.1`・
 * `gpt-5.6-luna`・2026-09-02）では1回27秒、入力64,086トークン（うち29,952がキャッシュ読み）で
 * 見出し・要約・出典URL付きの記事が返った。**相談の1往復の5倍ほど重い**ので、間隔の歯止めを
 * 緩めるときはサブスクの利用枠（5時間ローリング・週次）の減りを見ること。
 *
 * **お知らせ（`Notice`）には積まない。Pushにもしない。** ニュースは「逃すと困る」ものではなく、
 * 用件と同じ経路に流すと、いちばん埋もれさせたくない用件まで巻き添えで読み飛ばされる（#79）。
 */

/** 仕入れの間隔。前回の仕入れ（成否を問わない）からこれだけあいていなければ走らない。 */
export const TOPIC_REFRESH_INTERVAL_MS = 60 * 60 * 1000;

/**
 * 失敗した回のあとに空ける間隔。
 *
 * 通常の間隔より短くして早めにやり直すが、0にはしない——Codexが落ちている間、3分ごとの
 * 問い合わせのたびに27秒の子プロセスを起こし続けることになる。
 */
const TOPIC_RETRY_INTERVAL_MS = 15 * 60 * 1000;

/** ダッシュボードに出す期間。これより古い記事は「最近の話題」ではない。 */
export const TOPIC_LIFETIME_MS = 24 * 60 * 60 * 1000;

/** ダッシュボードの「話題」に出す件数。 */
export const TOPIC_BUBBLE_LIMIT = 3;

/**
 * 定時のお知らせ（#362）の前に仕入れるときの最小の間隔。前回の仕入れからこれだけあいていなければ、
 * 溜まっている話題をそのまま使う（同じ時刻に複数の定時があっても、仕入れは1回で済む）。
 */
export const TOPIC_SCHEDULE_MIN_INTERVAL_MS = 30 * 60 * 1000;

/** 重複をまとめる前に引く件数。まとめたあとに上限へ切るため、上限より多めに取る。 */
const TOPIC_MERGE_FETCH = 60;

/** 種類ごとに仕入れる件数。 */
const TOPICS_PER_CATEGORY = 2;

/**
 * `codex --search exec` を待つ上限。
 *
 * 実測27秒の4倍強。お知らせ選定（60秒。`notices.ts`）より長いのは、検索が2回走ると
 * そのぶん伸びるため。応答後のバックグラウンドで走るので、長くても画面は待たされない。
 */
const CODEX_TIMEOUT_MS = 150 * 1000;

/**
 * 直近の仕入れの記録。**プロセス内にだけ持つ**（#93の `lastRuns` と同じ置き方）。
 *
 * DBの `fetchedAt` だけを見ていると、0件しか取れなかった回・失敗した回で時刻が進まず、
 * 3分ごとの問い合わせのたびに仕入れ直してしまう。ここには成否を問わず「叩いた時刻」を残す。
 * 失っても1回余分に仕入れるだけ（プロセス再起動の直後は、DB側の `fetchedAt` が歯止めになる）。
 */
type Attempt = { at: number; failed: boolean; running: boolean };
const attempts = new Map<string, Attempt>();

/** 吹き出しの輪へ渡す1件。 */
export type TopicBubble = {
  id: string;
  /** 秘書が話題として振る一言。吹き出しに出るのはこれ。 */
  lead: string;
  title: string;
  /** 出典。`safeNoticeUrl()` を通した値だけを載せる（`href` へそのまま入るため）。 */
  url: string | null;
  category: string;
};

/** 「話題」ページに並べる1件。 */
export type TopicRow = {
  id: string;
  category: string;
  title: string;
  summary: string;
  lead: string;
  url: string | null;
  sourceName: string;
  publishedOn: string;
  /** 元記事の共有用の画像（#1269）。まとめた記事は代表に無ければ他の記事から借りる。 */
  imageUrl: string | null;
  /** 元記事の紹介文（#1269）。詳細画面に出す。代表の記事のものだけ。 */
  excerpt: string | null;
  fetchedAt: Date;
  /**
   * 初めて取り込んだ時刻（#418）。**仕入れ直しでは進まない**（`fetchedAt` は進む）。話題の画面の
   * 「新着」「取り込み回」はこちらで見る。まとめた記事は、その中で最も新しいもの。
   */
  createdAt: Date;
  /** 同じ出来事を報じている他の記事（#362。まとめた記事）。無ければ空。 */
  alsoReported: { title: string; url: string | null; sourceName: string }[];
  /** まとめた記事すべて（代表を含む）の `Topic.id`。定時のお知らせが `spokenAt` を付けるのに使う。 */
  mergedIds: string[];
};

export type TopicBoard = {
  /** 利用者が持っている種類（無効のものも含む。並び順どおり）。 */
  categories: TopicCategory[];
  /** 最後に仕入れた時刻。まだ一度も無ければnull。 */
  lastFetchedAt: Date | null;
  /** 期間内の話題（新しい順）。同じ出来事の記事は1件にまとめてある（#362）。「すべて」タブ用。 */
  topics: TopicRow[];
  /**
   * テーマ別タブ用（#404）。キーは種類の`id`（削除済みの種類は`OTHER_CATEGORY_ID`）。
   *
   * **`topics`から`row.category`で絞り込まない。** 重複統合（`groupDuplicateTopics()`）は
   * 見出し・要点の類似度だけで判定しテーマを見ないため、`topics`はテーマをまたいで統合済み——
   * 代表記事（`primary`）が選ばれたテーマ以外は`alsoReported`側に埋もれ、`row.category`だけで
   * 絞るとそのテーマのタブから記事ごと消える。ここではテーマごとに生の`Topic[]`を絞り込んでから
   * 個別に`groupDuplicateTopics()`を通し直すので、同じ出来事が複数のテーマで報じられていれば
   * それぞれのタブに独立して現れる（「すべて」では二重に見せない）。
   *
   * 無効化した種類でも、その種類の話題が現存すればキーを持つ（無効かつ話題も無い種類は持たない）。
   * 削除済み（`categories`に無い）テーマの話題は、該当があるときだけ`OTHER_CATEGORY_ID`へ入る。
   */
  byCategory: Record<string, TopicRow[]>;
  /** 重複としてまとめた記事の数（画面の注記に使う。「すべて」タブの分だけ）。 */
  mergedCount: number;
  /** 吹き出しへ回している件数の上限。画面の注記に使う。 */
  bubbleLimit: number;
  /** 期間（時間）。画面の注記に使う。 */
  lifetimeHours: number;
};

function urlHashOf(url: string): string {
  return createHash("sha256").update(url).digest("hex");
}

/** 日本時間の日付と時刻（プロンプトへ「いま」を伝えるため）。 */
function jstStamp(now: Date): string {
  return new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "long",
    day: "numeric",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).format(now);
}

function toRow(topic: Topic, others: Topic[] = []): TopicRow {
  return {
    id: topic.id,
    category: topic.category,
    title: topic.title,
    summary: topic.summary,
    lead: topic.lead,
    // 保存時にも通しているが、出すときにもう一度通す（`Notice.url` と同じ扱い。#137）。
    url: safeNoticeUrl(topic.url),
    sourceName: topic.sourceName,
    publishedOn: topic.publishedOn,
    // 保存時にも通しているが、`<img>` へ渡す前にもう一度通す。
    imageUrl: [topic, ...others].map((item) => safeImageUrl(item.imageUrl)).find((value) => value !== null) ?? null,
    excerpt: topic.excerpt,
    fetchedAt: topic.fetchedAt,
    createdAt: new Date(Math.max(topic.createdAt.getTime(), ...others.map((other) => other.createdAt.getTime()))),
    alsoReported: others.map((other) => ({
      title: other.title,
      url: safeNoticeUrl(other.url),
      sourceName: other.sourceName,
    })),
    mergedIds: [topic.id, ...others.map((other) => other.id)],
  };
}

function groupToRow(group: TopicGroup<Topic>): TopicRow {
  return toRow(group.primary, group.others);
}

/** 期間内の話題を新しい順に引く。 */
async function recentTopics(userId: string, now: Date, take: number): Promise<Topic[]> {
  return db.topic.findMany({
    where: { userId, fetchedAt: { gt: new Date(now.getTime() - TOPIC_LIFETIME_MS) } },
    // 同じ回に仕入れたものは `fetchedAt` が同じなので、第2のキーで並びを固定する。
    orderBy: [{ fetchedAt: "desc" }, { id: "asc" }],
    take,
  });
}

/**
 * 吹き出しの輪へ渡す話題。**例外を外へ出さない**（`resolveChatter()` と同じ理由）。
 *
 * 呼び出し元はお知らせを返すRoute Handlerで、話題が引けなかったせいでお知らせまで返らなく
 * なる方が重い。
 */
export async function topicsForBubble(userId: string, now = new Date()): Promise<TopicBubble[]> {
  try {
    // 同じ出来事は1枠にまとめる（#362）。まとめる前に多めに引いてから上限へ切る。
    const groups = groupDuplicateTopics(await recentTopics(userId, now, TOPIC_MERGE_FETCH)).slice(0, TOPIC_BUBBLE_LIMIT);
    const topics = groups.map((group) => group.primary);
    return topics.map((topic) => ({
      id: topic.id,
      lead: topic.lead,
      title: topic.title,
      url: safeNoticeUrl(topic.url),
      category: topic.category,
    }));
  } catch (error) {
    console.error("[aide-bot] 話題の取得に失敗した", error);
    return [];
  }
}

/** 「話題」ページに出す一式。 */
export async function topicBoard(userId: string, now = new Date()): Promise<TopicBoard> {
  const [categories, topics, latest] = await Promise.all([
    listTopicCategories(userId),
    recentTopics(userId, now, TOPIC_MERGE_FETCH),
    db.topic.findFirst({
      where: { userId },
      orderBy: { fetchedAt: "desc" },
      select: { fetchedAt: true },
    }),
  ]);

  const groups = groupDuplicateTopics(topics);

  const knownIds = new Set(categories.map((category) => category.id));
  const byCategory: Record<string, TopicRow[]> = {};
  for (const category of categories) {
    const inCategory = topics.filter((topic) => topic.category === category.id);
    if (!category.enabled && inCategory.length === 0) continue; // 空の無効テーマにタブは作らない。
    byCategory[category.id] = groupDuplicateTopics(inCategory).map(groupToRow);
  }
  const other = topics.filter((topic) => !knownIds.has(topic.category));
  if (other.length > 0) byCategory[OTHER_CATEGORY_ID] = groupDuplicateTopics(other).map(groupToRow);

  return {
    categories,
    lastFetchedAt: latest?.fetchedAt ?? null,
    topics: groups.map(groupToRow),
    byCategory,
    mergedCount: topics.length - groups.length,
    bubbleLimit: TOPIC_BUBBLE_LIMIT,
    lifetimeHours: TOPIC_LIFETIME_MS / (60 * 60 * 1000),
  };
}

/**
 * 左メニュー・下部タブのバッジに出す未読件数（#964）。期間内の話題を同じ出来事ごとに1件へまとめ、
 * 代表の `createdAt` が `seenAt`（話題の画面を見た時刻）より後のものを数える。画面の「新着」と同じ定義
 * （`unreadCount()`）で、`seenAt` が無い初回は0件。
 */
export async function unreadTopicCount(userId: string, seenAt: Date | null, now = new Date()): Promise<number> {
  if (seenAt === null) return 0;
  const topics = await db.topic.findMany({
    where: { userId, fetchedAt: { gt: new Date(now.getTime() - TOPIC_LIFETIME_MS) } },
    select: { id: true, title: true, summary: true, createdAt: true },
    orderBy: [{ fetchedAt: "desc" }, { id: "asc" }],
    take: TOPIC_MERGE_FETCH,
  });
  return unreadCount(
    groupDuplicateTopics(topics).map((group) => group.primary),
    seenAt,
  );
}

/**
 * `codex --search exec` へ渡す1本のプロンプト。
 *
 * Codexにはシステムプロンプトを別に渡す口が無い（`buildNoticePrompt()` と同じ）。
 * **JSONだけを返させる。** お知らせ選定（#93）はJSONを避けて行の形にしたが、ここは1件に
 * 5つの項目があり、行の形では区切りが本文に紛れる。コードフェンスで包まれたり前置きが付いたり
 * する揺れは `parseTopics()` 側で吸収する。
 */
function buildTopicPrompt(chosen: TopicCategory[], now: Date): string {
  const total = chosen.length * TOPICS_PER_CATEGORY;

  const rules = [
    `いまは日本時間で ${jstStamp(now)} です。直近24時間以内に報じられた記事だけを選ぶ`,
    `種類ごとに${TOPICS_PER_CATEGORY}件、合計${total}件まで。同じ出来事を2件にしない`,
    "報道機関や公式発表など一次情報に近い記事を選ぶ。まとめサイト・SNSの投稿・広告は選ばない",
    "url は検索結果に実在する記事のURLをそのまま書く。作らない・短縮しない",
    "summary は記事に書かれている事実だけを80文字以内で。推測や意見を足さない",
    "lead は秘書が利用者に雑談として話題を振る一言。50文字以内の話し言葉で、「〜だそうです」のように伝聞で書く。" +
      "利用者の事情（住まい・仕事・家族など）を決めつけない。問いかけで終えてもよい。見出し・URL・数字の羅列は入れない",
    "出力はJSONの配列だけ。前置き・説明・コードフェンス・末尾の一文は一切書かない",
  ];

  const shape =
    `[{"category": "${chosen.map((category) => category.id).join("|")}", "title": "見出し（40文字以内）", "summary": "要点（80文字以内）", ` +
    '"lead": "秘書の一言（50文字以内）", "url": "https://...", "source": "媒体名", "publishedOn": "YYYY-MM-DD"}]';

  return [
    `${SECRETARY_INTRO}利用者が雑談の話題にできそうな最近のニュースを、ウェブ検索で集めてください。`,
    "集める種類:",
    chosen.map((category) => `- ${category.id}（${category.label}）: ${category.scope}`).join("\n"),
    "決まりごと:",
    rules.map((rule) => `- ${rule}`).join("\n"),
    // lead は吹き出しにそのまま出る秘書の一言なので、話し方を揃える（#226）。
    // title・summary は記事の要約で、口調を持ち込まない。
    `lead の話し方:\n${SECRETARY_VOICE_RULES.map((rule) => `- ${rule}`).join("\n")}`,
    `出力の形:\n${shape}`,
  ].join("\n\n");
}

type ParsedTopic = {
  category: string;
  title: string;
  summary: string;
  lead: string;
  url: string;
  sourceName: string;
  publishedOn: string;
};

/** `Topic.url` は `VarChar(500)`。超えるとupsertが例外になり、同じ返答の仕入れが失敗し続けるので読み飛ばす（#455）。 */
const TOPIC_URL_MAX = 500;

function clip(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

/**
 * モデルの返答からJSON配列を取り出す。**読めない形なら空の配列**（例外にしない）。
 *
 * - コードフェンスや前置きが付いていても、最初の `[` から最後の `]` までを読む
 * - 1件ごとに検証し、壊れた要素は落として残りを使う。全部を捨てると、1件のURLが欠けた
 *   だけでその回の仕入れが無駄になる
 * - `url` は `safeNoticeUrl()` を通し、かつ絶対URL（`http(s)://`）だけを受け付ける。
 *   アプリ内のパス（`/` 始まり）は記事ではない
 * - `url` が `TOPIC_URL_MAX`（500文字）を超える記事は読み飛ばす（切り詰めると別のURLになる）
 * - `category` は今回仕入れる種類に含まれるものだけ。外した種類の記事が混じって来ても入れない
 */
function parseTopics(answer: string, categories: TopicCategory[]): ParsedTopic[] {
  const start = answer.indexOf("[");
  const end = answer.lastIndexOf("]");
  if (start < 0 || end <= start) return [];

  let raw: unknown;
  try {
    raw = JSON.parse(answer.slice(start, end + 1));
  } catch {
    return [];
  }
  if (!Array.isArray(raw)) return [];

  const parsed: ParsedTopic[] = [];
  const seen = new Set<string>();

  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const record = item as Record<string, unknown>;

    const category = record.category;
    if (typeof category !== "string" || !categories.some((item) => item.id === category)) continue;

    const url = safeNoticeUrl(typeof record.url === "string" ? record.url : null);
    if (!url || url.startsWith("/") || url.length > TOPIC_URL_MAX || seen.has(url)) continue;

    const title = clip(record.title, 120);
    const summary = clip(record.summary, 400);
    const lead = clip(record.lead, 200);
    if (title === "" || summary === "" || lead === "") continue;

    seen.add(url);
    parsed.push({
      category,
      title,
      summary,
      lead,
      url,
      sourceName: clip(record.source, 120),
      publishedOn: /^\d{4}-\d{2}-\d{2}$/.test(clip(record.publishedOn, 10)) ? clip(record.publishedOn, 10) : "",
    });
  }

  return parsed;
}

/**
 * 仕入れを1回走らせ、溜めた件数を返す。**失敗は投げる**（呼び出し元が記録して黙る）。
 *
 * 使った量は、読める形で返ってきたかに関わらず `ApiUsage` へ残す（#133）。上限に掛かった回は `usage` がnullで行が作られない——`turn.completed` が届いて
 * いないので、そこまでの消費量が分からない。
 */
async function fetchTopics(userId: string, categories: TopicCategory[], now: Date): Promise<number> {
  const result = await runCodexRecorded({
    userId,
    feature: "topic",
    label: "ニュースの仕入れ",
    model: await modelFor(userId, "topic"),
    prompt: buildTopicPrompt(categories, now),
    timeoutMs: CODEX_TIMEOUT_MS,
    search: true,
  });

  // `--search` 付きでは「調べます」の一言が先に別の `agent_message` で届く。JSONは最後の1件にある。
  const answer = result.messages.filter((message) => message.trim() !== "").at(-1) ?? "";
  const topics = parseTopics(answer, categories);

  if (topics.length === 0) {
    // 読めない形で返ってきた回。何も溜めないが、失敗としては扱わない——同じ検索をすぐ
    // 叩き直しても結果は変わらない（お知らせ選定の「黙った回」と同じ考え方）。
    console.warn("[aide-bot] 話題の仕入れで読める記事が0件だった", { head: answer.slice(0, 200) });
    return 0;
  }

  // 元記事の共有用の画像と紹介文（#1269）。まとめて並行に読み、取れなくても仕入れは続ける。
  const previews = await Promise.all(topics.map((topic) => fetchLinkPreview(topic.url)));

  // 同じ記事が仕入れ直されたら `fetchedAt` を進めて前へ戻す。upsertなので二重には増えない。
  for (const [index, topic] of topics.entries()) {
    const { url, sourceName, publishedOn, ...rest } = topic;
    const { imageUrl, excerpt } = previews[index];
    // 今回読めなかった項目は書かない（前に取れた画像を消さない）。
    const preview = { ...(imageUrl ? { imageUrl } : {}), ...(excerpt ? { excerpt } : {}) };
    const data = { ...rest, ...preview, url, sourceName, publishedOn, fetchedAt: now };
    await db.topic.upsert({
      where: { userId_urlHash: { userId, urlHash: urlHashOf(url) } },
      create: { userId, urlHash: urlHashOf(url), ...data },
      update: data,
    });
  }

  return topics.length;
}

/**
 * 手動ボタン（#660）の仕入れ。**待って結果を返す**。間隔（成功後の1時間・失敗後の15分）は見ず、
 * 押されたら必ず取りに行く。同じ利用者の仕入れが走っている間は `busy`、仕入れる種類が0なら `disabled`。
 * 仕入れ自体の失敗は `failed` で返し、前処理（種類の読み出しなど）で落ちた回だけ投げる。
 *
 * 画面を開いたときの自動仕入れは#660でやめた。仕入れの起点は、この口と定時のお知らせの直前だけ。
 */
export function refreshTopicsNow(userId: string, now = new Date()): Promise<TopicRefreshResult> {
  return startRefresh(userId, now, 0, true);
}

/** 仕入れを試みた結果。定時のお知らせ（#362）が「送る前に何が起きたか」を読むために返す。 */
export type TopicRefreshResult = "fetched" | "fresh" | "busy" | "failed" | "disabled";

/**
 * 定時のお知らせ（#362）の直前に仕入れる。**待って結果を返す**（呼び出し元はcronの `after()` の中）。
 *
 * 同じ利用者の仕入れと錠（`attempts`）を共有するので、手動ボタンの仕入れと重ならない。
 * 前回から `TOPIC_SCHEDULE_MIN_INTERVAL_MS` あいていなければ走らせず、溜まっているものを使う。
 * **例外は外へ出さず `failed` で返す**——仕入れに失敗しても、溜まっている話題があれば送れる。
 */
export async function refreshTopicsForSchedule(userId: string, now = new Date()): Promise<TopicRefreshResult> {
  try {
    return await startRefresh(userId, now, TOPIC_SCHEDULE_MIN_INTERVAL_MS);
  } catch (error) {
    console.error("[aide-bot] 定時のお知らせの前の話題の仕入れに失敗した", error);
    return "failed";
  }
}

/**
 * 仕入れの共通の入口。手動ボタン（`force`）は間隔とDB上の最新時刻を見ない。`intervalMs` は
 * 「成功した前回からこれだけあいていなければ走らせない」間隔。**仕入れ自体の失敗は投げず `failed`
 * で返し**、その前（種類・DBの読み出し）で落ちた回だけ投げる。
 */
async function startRefresh(
  userId: string,
  now: Date,
  intervalMs: number,
  force = false,
): Promise<TopicRefreshResult> {
  const attempt = attempts.get(userId);
  if (attempt?.running) return "busy";

  if (attempt && !force) {
    const interval = attempt.failed ? TOPIC_RETRY_INTERVAL_MS : intervalMs;
    if (now.getTime() - attempt.at < interval) return attempt.failed ? "failed" : "fresh";
  }

  // 「走っている」印は、ここまでの同期の判定を通った直後、DBを待つ前に立てる。DBを2回待った後に
  // 立てると、その窓に別の端末の問い合わせが重なって両方が仕入れを始める（1回が約38万トークン。
  // compactの `running` や朝の見通しの `inFlight` と同じく、判定の直後に同期的に印を立てる）。
  // 走らせないと決まった回は `release()` で印を前回の記録へ戻す。
  const previous = attempt;
  attempts.set(userId, { at: now.getTime(), failed: false, running: true });
  const release = () => {
    if (previous) attempts.set(userId, previous);
    else attempts.delete(userId);
  };

  let categories: TopicCategory[];
  try {
    categories = (await listTopicCategories(userId)).filter((category) => category.enabled);
    if (categories.length === 0) {
      release();
      return "disabled";
    }

    const latest = await db.topic.findFirst({
      where: { userId },
      orderBy: { fetchedAt: "desc" },
      select: { fetchedAt: true },
    });
    if (!force && latest && now.getTime() - latest.fetchedAt.getTime() < intervalMs) {
      // 再起動の直後など、プロセス内の記録は無いがDB上は仕入れたばかり。記録だけ復元して戻る。
      attempts.set(userId, { at: latest.fetchedAt.getTime(), failed: false, running: false });
      return "fresh";
    }
  } catch (error) {
    // 印を戻さないと、仕入れの前に落ちた回のあとずっと「走っている」ままになる。
    release();
    throw error;
  }

  try {
    const count = await fetchTopics(userId, categories, now);
    console.log(`[aide-bot] 話題を${count}件仕入れた`);
    attempts.set(userId, { at: now.getTime(), failed: false, running: false });
    return "fetched";
  } catch (error) {
    console.error("[aide-bot] 話題の仕入れに失敗した", error);
    attempts.set(userId, { at: now.getTime(), failed: true, running: false });
    return "failed";
  }
}

/** 試し検索の間隔（利用者ごと）。1回が約1種類ぶんの検索で、押されるたびに走らせない。 */
const PREVIEW_INTERVAL_MS = 60 * 1000;
/** 終わった時刻（間隔は終わってから数える）。走っている間は `previewRunning` が断る。 */
const previewAttempts = new Map<string, number>();
const previewRunning = new Set<string>();

export type TopicPreview =
  | { ok: true; articles: { title: string; summary: string; url: string; sourceName: string; publishedOn: string }[] }
  | { ok: false; error: string; status: 429 | 502 };

/**
 * 種類の説明文でどんな記事が集まるかを試す（#345）。**DBへは何も書かない**——記事も吹き出しへの
 * 反映もしない。仕入れと同じプロンプト・同じ読み取りを1種類だけで通す。使った量は `ApiUsage`
 * へ残る（`fetchTopics()` と同じ `runCodexRecorded()`）。
 */
export async function previewTopics(
  userId: string,
  draft: { label: string; scope: string },
  now = new Date(),
): Promise<TopicPreview> {
  if (previewRunning.has(userId)) {
    return { ok: false, status: 429, error: "試し検索を実行中です。終わるまでお待ちください。" };
  }
  const last = previewAttempts.get(userId);
  if (last !== undefined && now.getTime() - last < PREVIEW_INTERVAL_MS) {
    return { ok: false, status: 429, error: "試し検索は1分に1回までです。少し待ってからもう一度お試しください。" };
  }
  previewRunning.add(userId);

  // 未保存の種類には `key` が無いので仮のidで組む。プロンプトの形の指示と `parseTopics()` の両方へ同じ値を渡す。
  const category: TopicCategory = { id: "preview", label: draft.label, short: draft.label, scope: draft.scope, enabled: true };
  try {
    const result = await runCodexRecorded({
      userId,
      feature: "topic",
      label: "ニュースの試し検索",
      model: await modelFor(userId, "topic"),
      prompt: buildTopicPrompt([category], now),
      timeoutMs: CODEX_TIMEOUT_MS,
      search: true,
    });
    const answer = result.messages.filter((message) => message.trim() !== "").at(-1) ?? "";
    const articles = parseTopics(answer, [category]).map(({ title, summary, url, sourceName, publishedOn }) => ({
      title,
      summary,
      url,
      sourceName,
      publishedOn,
    }));
    return { ok: true, articles };
  } catch (error) {
    console.error("[aide-bot] 話題の試し検索に失敗した", error);
    return { ok: false, status: 502, error: "検索に失敗しました。時間をおいてもう一度お試しください。" };
  } finally {
    previewRunning.delete(userId);
    previewAttempts.set(userId, Date.now());
  }
}

/**
 * 定時のお知らせ（#344）に載せる、まだ振っていない話題。期間内のものを新しい順に。`category` が `all` なら種類を問わない。
 * **同じ出来事は1件にまとめ、そのうち1つでもすでに振っていれば出さない**（#362。別の媒体の記事だけ
 * 新しく仕入れられても、同じ話を二度は送らない）。**例外は投げる**（呼び出し側が「黙る」と「失敗」を分ける）。
 */
export async function topicsForScheduledPush(
  userId: string,
  category: string,
  limit: number,
  now = new Date(),
): Promise<TopicRow[]> {
  const topics = await db.topic.findMany({
    where: {
      userId,
      fetchedAt: { gt: new Date(now.getTime() - TOPIC_LIFETIME_MS) },
      ...(category === SCHEDULED_PUSH_ALL ? {} : { category }),
    },
    orderBy: [{ fetchedAt: "desc" }, { id: "asc" }],
    take: TOPIC_MERGE_FETCH,
  });

  // すでに振った（声かけ・定時のお知らせ）話題は二度は出さない（`Topic.spokenAt`）。
  return unspokenGroups(groupDuplicateTopics(topics))
    .slice(0, limit)
    .map(groupToRow);
}
