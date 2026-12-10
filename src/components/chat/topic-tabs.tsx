"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { jstDayKey, jstTimeLabel } from "@/lib/day-key";
import { isBackToPreviousTopic, parseTopicHash, topicHash } from "@/lib/topic-hash";
import { buildTimeline } from "@/lib/topic-timeline";
import { OTHER_CATEGORY_ID, topicCategoryShort, type TopicCategory } from "@/lib/topic-categories";
import { cn } from "@/lib/utils";

// `topics.ts` はサーバー専用（Prisma・Codexの起動に触れる）なので、型だけをこの1本の
// `import type` で読む。値の import と同じ文にまとめない——1つでも値を読むと、バンドラーは
// モジュール全体（`node:child_process` に触れる依存を含む）をクライアントの束へ引き込む。
import type { TopicRow } from "@/lib/topics";

import { TopicDetail } from "./topic-detail";
import { ExternalArrow, TopicVisual } from "./topic-visual";

const ALL_TAB_ID = "all";
/** これより短い横移動はページの縦スクロールとして扱い、タブは切り替えない。 */
const SWIPE_THRESHOLD_PX = 48;

type Tab = { id: string; label: string; rows: TopicRow[] };

type Props = {
  /** 利用者が持っている種類（無効のものも含む。並び順どおり）。チップの表示名の解決にも使う。 */
  categories: TopicCategory[];
  /** 「すべて」タブの中身（全体で1回だけ重複統合したもの）。 */
  allTopics: TopicRow[];
  /** テーマ別タブの中身。`src/lib/topics.ts` の `TopicBoard.byCategory` を参照。 */
  byCategory: Record<string, TopicRow[]>;
  /**
   * 前回この画面を開いた時刻（#418）。**初回のpropsを `useState` に固定して使う**——`router.refresh()` で
   * 描き直されて新しい値が届いても、開いたばかりの「NEW」をその場で消さないため。
   */
  seenAt: Date | null;
  /** 取り込み回の見出しに日付を添えるか（今日以外）の判定に使う。 */
  now: Date;
  /** 記事が1件も無いときに出す内容。0件でもこの部品は置く——ウィジェットの `#` を受けるため（#1531）。 */
  empty: ReactNode;
};

/**
 * ニュースのテーマ別タブ（#404）。先頭「すべて」＋種類ごとにニュースを絞り込んで表示する。
 *
 * タップに加え、一覧の上で左右にスワイプしても隣のタブへ切り替えられる。判定は`touchend`まで
 * 待って合計の移動距離だけを見る——`touchmove`で`preventDefault()`しないので、ページの縦
 * スクロールを妨げない。タブバー自体の横スクロール（タブ数が多いとき）は、そのすぐ下の
 * カードにだけスワイプ判定を置くことで両立させている。
 */
export function TopicTabs({ categories, allTopics, byCategory, seenAt: initialSeenAt, now, empty }: Props) {
  const [seenAt] = useState(initialSeenAt);
  const [todayKey] = useState(() => jstDayKey(now));
  const tabs = useMemo<Tab[]>(() => {
    const list: Tab[] = [{ id: ALL_TAB_ID, label: "すべて", rows: allTopics }];
    for (const category of categories) {
      const rows = byCategory[category.id];
      if (rows) list.push({ id: category.id, label: category.short, rows });
    }
    const other = byCategory[OTHER_CATEGORY_ID];
    if (other) list.push({ id: OTHER_CATEGORY_ID, label: "その他", rows: other });
    return list;
  }, [categories, allTopics, byCategory]);

  const [activeId, setActiveId] = useState<string>(ALL_TAB_ID);
  // 開いている詳細（#1269）。一覧は後ろに残すので、閉じてもタブ・スクロール位置・NEWの印は変わらない。
  const [opened, setOpened] = useState<TopicRow | null>(null);

  // `/topics#a=<id>` で直接開いた回（ウィジェット。#1527）。代表の記事は仕入れ直しで入れ替わるので、
  // まとめた記事すべてから探す。詳細の「戻る」は `history.back()` なので、戻り先に一覧の履歴がある形にする。
  // - 読み込んで開いた回: 一覧の履歴が無いので、指定を外してから詳細に履歴を積ませる。無ければ一覧のまま
  // - /topics を開いている間に押した回（`#` だけの移動。履歴のstateは空）: 指定を代表の記事へ書き換えて開く。
  //   画面を開いた後に仕入れた記事は手元に無いので、読み込み直して上の回に任せる（#1531）
  // - 戻る操作で前の記事の指定に着いた回（詳細を開いたまま次の記事を押した跡）: もう1つ戻る（#1531）
  // - 「進む」で詳細の指定に着いた回: 開き直す（#1536。戻るとの見分けは移動の前後の段数。`topic-hash.ts`）
  const rowsRef = useRef(allTopics);
  // Next.jsの履歴のstate。`#` だけの移動で積まれた履歴は持たず、そのまま戻って着くと画面が読み込み直される。
  const routerStateRef = useRef<unknown>(null);
  useEffect(() => {
    rowsRef.current = allTopics;
    if (window.history.state?.__NA) routerStateRef.current = window.history.state;
  }, [allTopics]);
  useEffect(() => {
    let timer: number | undefined;
    const openFromHash = (loaded: boolean, step = 1) => {
      const id = parseTopicHash(window.location.hash)?.id;
      if (!id) return;
      window.clearTimeout(timer);
      // 1拍おく。読み込み直後はNext.jsが履歴の扱いを差し込む前。
      timer = window.setTimeout(() => {
        const row = rowsRef.current.find((topic) => topic.mergedIds.includes(id));
        if (loaded) {
          window.history.replaceState(null, "", window.location.pathname);
        } else if (row) {
          const url = topicHash(row.id, step);
          // 先にstateを戻してから `null` で書き直すと、Next.jsがstateを引き継いでURLも追う。
          if (routerStateRef.current) window.history.replaceState(routerStateRef.current, "", url);
          window.history.replaceState(null, "", url);
        } else {
          window.location.reload();
          return;
        }
        if (row) setOpened(row);
      });
    };
    // 読むのは開いたときと `#` が変わったときだけ。描き直しのたびに読むと、詳細が積んだURLまで拾う。
    openFromHash(true);
    const onHashChange = (event: HashChangeEvent) => {
      const from = parseTopicHash(new URL(event.oldURL).hash);
      const to = parseTopicHash(new URL(event.newURL).hash);
      // stateが空なのは新しく押した回。いま開いている詳細の1段上に積まれている。
      if (window.history.state === null) openFromHash(false, (from?.step ?? 0) + 1);
      else if (isBackToPreviousTopic(from, to)) window.history.back();
      else openFromHash(false, to?.step);
    };
    window.addEventListener("hashchange", onHashChange);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("hashchange", onHashChange);
    };
  }, []);

  const activeIndex = Math.max(
    0,
    tabs.findIndex((tab) => tab.id === activeId),
  );
  const active = tabs[activeIndex] ?? tabs[0];

  const tabListRef = useRef<HTMLDivElement>(null);
  const firstRender = useRef(true);

  // 選択が変わったら、選択中のチップがタブ列の表示領域に収まるよう横だけ動かす（#1036）。
  // `scrollIntoView` は縦のページ位置まで動かしうるので使わず、タブ列の `scrollLeft` だけを触る。
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    const list = tabListRef.current;
    const chip = list?.querySelector<HTMLElement>(`[data-tab-id="${CSS.escape(active.id)}"]`);
    if (!list || !chip) return;
    // offsetLeft は位置指定の祖先が基準になるので、タブ列からの相対位置は矩形の差で求める。
    const chipLeft = chip.getBoundingClientRect().left - list.getBoundingClientRect().left + list.scrollLeft;
    const target = chipLeft - (list.clientWidth - chip.offsetWidth) / 2;
    const left = Math.max(0, Math.min(target, list.scrollWidth - list.clientWidth));
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    list.scrollTo({ left, behavior: reduce ? "auto" : "smooth" });
  }, [active.id]);

  const touch = useRef<{ x: number; y: number; deciding: boolean; horizontal: boolean } | null>(null);

  const onTouchStart = (event: React.TouchEvent) => {
    const point = event.touches[0];
    touch.current = { x: point.clientX, y: point.clientY, deciding: true, horizontal: false };
  };

  const onTouchMove = (event: React.TouchEvent) => {
    const state = touch.current;
    if (!state || !state.deciding) return;
    const point = event.touches[0];
    const dx = point.clientX - state.x;
    const dy = point.clientY - state.y;
    // 最初にある程度動いた時点で、縦スクロールなのか横スワイプなのかを決める。
    if (Math.abs(dx) > 10 || Math.abs(dy) > 10) {
      state.deciding = false;
      state.horizontal = Math.abs(dx) > Math.abs(dy);
    }
  };

  const onTouchEnd = (event: React.TouchEvent) => {
    const state = touch.current;
    touch.current = null;
    if (!state || !state.horizontal) return;
    const point = event.changedTouches[0];
    const dx = point.clientX - state.x;
    if (Math.abs(dx) < SWIPE_THRESHOLD_PX) return;
    // 右から左（dx<0）は次のタブ、左から右は前のタブ。端では何もしない（折り返さない）。
    const next = tabs[activeIndex + (dx < 0 ? 1 : -1)];
    if (next) setActiveId(next.id);
  };

  if (allTopics.length === 0) return empty;

  return (
    <div className="flex flex-col">
      <div
        ref={tabListRef}
        role="tablist"
        aria-label="ニュースのテーマ"
        className="flex gap-1.5 overflow-x-auto border-b border-border px-4 py-3 md:px-7 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {tabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            data-tab-id={tab.id}
            aria-selected={tab.id === active.id}
            onClick={() => setActiveId(tab.id)}
            className={cn(
              "flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-3 py-1.5 text-[0.78rem] font-bold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
              tab.id === active.id
                ? "border-topic bg-topic text-white"
                : "border-border bg-surface text-muted hover:text-foreground",
            )}
          >
            {tab.label}
            <span className="text-[0.6875rem] font-bold tabular-nums opacity-75">{tab.rows.length}</span>
          </button>
        ))}
      </div>

      {/* 右スワイプは前のテーマに使うので、メニューは開かない（#1245）。 */}
      <div data-swipe-drawer-ignore onTouchStart={onTouchStart} onTouchMove={onTouchMove} onTouchEnd={onTouchEnd}>
        {active.rows.length === 0 ? (
          <p key={active.id} className="topic-tab-fade flat-sec text-xs leading-relaxed text-muted">
            {active.id === ALL_TAB_ID ? "まだニュースがありません。" : `「${active.label}」のニュースはまだありません。`}
          </p>
        ) : (
          <section key={active.id} aria-label={`${active.label}のニュース`} className="topic-tab-fade">
            <Timeline rows={active.rows} categories={categories} seenAt={seenAt} todayKey={todayKey} onOpen={setOpened} />
          </section>
        )}
      </div>

      {/* 詳細はスワイプの判定の外に置く（中の操作でタブが切り替わらないように）。 */}
      {opened && <TopicDetail topic={opened} categories={categories} onClose={() => setOpened(null)} />}
    </div>
  );
}

/**
 * 取り込み回ごとの一覧（#418）。見出しは `sticky` で一覧の上端に固定し、次の回の見出しに押し出されて
 * 入れ替わる（#1290）。固定が回の終わりで外れるように、見出しと記事は回ごとの `<section>` に包む。
 */
function Timeline({
  rows,
  categories,
  seenAt,
  todayKey,
  onOpen,
}: {
  rows: TopicRow[];
  categories: TopicCategory[];
  seenAt: Date | null;
  todayKey: string;
  onOpen: (topic: TopicRow) => void;
}) {
  const batches = useMemo(() => buildTimeline(rows, seenAt), [rows, seenAt]);
  return (
    <div className="flex flex-col">
      {batches.map((batch) => {
        const dayKey = jstDayKey(batch.startedAt);
        const date = dayKey === todayKey ? "" : `${Number(dayKey.slice(5, 7))}/${Number(dayKey.slice(8, 10))} `;
        return (
          <section key={batch.key} className="flex flex-col">
            {/* 記事の出典リンク（`z-10`）より上に重ねる。 */}
            <h3 className="sticky top-0 z-20 flex items-center gap-2 border-b border-border bg-background px-4 py-1.5 text-[0.6875rem] font-normal text-muted md:px-7">
              <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-topic" />
              <b className="text-xs tabular-nums text-foreground">
                {date}
                {jstTimeLabel(batch.startedAt)}
              </b>
              <span>に取り込み・{batch.rows.length}件</span>
            </h3>
            {batch.rows.map(({ row, unread }) => (
              <TopicArticle key={row.id} topic={row} categories={categories} unread={unread} onOpen={onOpen} />
            ))}
          </section>
        );
      })}
    </div>
  );
}

/**
 * 1件ぶん（#1269）。左に種類の頭文字、右に見出し・要点・画像（無ければリンクカード）・種類と媒体の行。
 *
 * **押すと詳細を開き、外へは飛ばさない。** 見出しのボタンを記事全体へ広げ（`after:inset-0`）、
 * 出典への直接のリンクだけをその上（`z-10`）に置く。
 */
function TopicArticle({
  topic,
  categories,
  unread,
  onOpen,
}: {
  topic: TopicRow;
  categories: TopicCategory[];
  unread: boolean;
  onOpen: (topic: TopicRow) => void;
}) {
  const category = topicCategoryShort(categories, topic.category);

  return (
    <article className="relative flex gap-3 border-b border-border px-4 py-4 md:px-7">
      <div className="flex shrink-0 flex-col items-center gap-1.5">
        <span
          aria-hidden="true"
          className="grid size-10 place-items-center rounded-xl bg-topic-surface text-base font-extrabold text-topic"
        >
          {Array.from(category)[0]}
        </span>
        {unread && <span className="text-[0.625rem] font-extrabold leading-none tracking-wide text-accent">NEW</span>}
      </div>
      <div className="min-w-0 flex-1">
        <h4 className="text-[1.03rem] font-bold leading-snug [overflow-wrap:anywhere]">
          <button
            type="button"
            onClick={() => onOpen(topic)}
            className="text-left font-bold after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:outline-offset-[-2px] focus-visible:after:outline-accent"
          >
            {topic.title}
          </button>
        </h4>
        <p className="mt-1 text-sm leading-relaxed [overflow-wrap:anywhere]">{topic.summary}</p>
        <TopicVisual topic={topic} className="mt-2.5" />
        <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
          <span className="font-bold text-topic">{category}</span>
          {topic.sourceName !== "" &&
            (topic.url ? (
              <a
                href={topic.url}
                target="_blank"
                rel="noopener noreferrer"
                className="relative z-10 inline-flex items-center gap-0.5 underline underline-offset-2"
              >
                {topic.sourceName}
                <ExternalArrow />
              </a>
            ) : (
              <span>{topic.sourceName}</span>
            ))}
          {topic.publishedOn !== "" && <span className="tabular-nums">{topic.publishedOn}</span>}
          {topic.alsoReported.length > 0 && (
            <span className="rounded-md bg-accent-surface px-2 py-0.5 text-[0.6875rem] font-bold text-accent">
              {topic.alsoReported.length + 1}社が報道
            </span>
          )}
          <span aria-hidden="true" className="ml-auto">
            詳しく ›
          </span>
        </div>
      </div>
    </article>
  );
}
