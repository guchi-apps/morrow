"use client";

import { ArrowLeft } from "lucide-react";
import { useEffect, useRef } from "react";

import { jstTimeLabel } from "@/lib/day-key";
import { topicCategoryShort, type TopicCategory } from "@/lib/topic-categories";
import { parseTopicHash, topicHash } from "@/lib/topic-hash";

import type { TopicRow } from "@/lib/topics";

import { ExternalArrow, TopicVisual } from "./topic-visual";

type Props = {
  topic: TopicRow;
  categories: TopicCategory[];
  onClose: () => void;
};

/**
 * ニュースの詳細（#1269）。一覧の上に全面で重ねる。**別のページにしないのは、戻ったときに
 * タブ・スクロール位置・NEWの印が失われないようにするため。**
 *
 * 開くと履歴を1つ積む（`#a=<id>`。`?` にすると、開いている間の `router.refresh()` が画面全体の読み込み直しになる）ので、端末の「戻る」・端スワイプでも閉じられる。閉じる操作は
 * すべて `history.back()` に寄せ、実際に閉じるのは `popstate` の1か所。
 */
export function TopicDetail({ topic, categories, onClose }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = onClose;
  });

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) {
      dialog.showModal();
      // 既定は最初のボタンへフォーカスが移り、開くたびに枠線が出る。面そのものへ置く。
      dialog.focus();
    }
    // 開発時のStrictModeはeffectを2回走らせるので、積んであれば積み直さない。ウィジェットや「進む」で
    // 着いた回も指定がすでにある（段数 `s` が付くことがあるのでidで比べる）。
    if (parseTopicHash(window.location.hash)?.id !== topic.id) window.history.pushState(null, "", topicHash(topic.id));
    const onPop = () => closeRef.current();
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [topic.id]);

  const close = () => window.history.back();
  const others = topic.alsoReported;

  return (
    <dialog
      ref={ref}
      aria-labelledby="topic-detail-title"
      // 開いている間はiOSの殻に控えを保存させない。保存の鍵は `#` を見ないので、詳細が重なった画面が
      // 一覧の控えを上書きする（#1531。`WebViewModel.swift`）。
      data-snapshot-pending=""
      tabIndex={-1}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      className="fixed inset-0 m-0 h-[var(--app-height)] max-h-none w-full max-w-none bg-surface p-0 text-foreground outline-none"
    >
      <div className="flex h-full flex-col">
        <div className="border-b border-border px-3 pb-2 pt-[calc(env(safe-area-inset-top)+0.5rem)]">
          <button
            type="button"
            onClick={close}
            className="flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-sm font-bold focus-visible:outline-2 focus-visible:outline-accent"
          >
            <ArrowLeft className="size-4" aria-hidden="true" />
            一覧へ戻る
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto pb-[var(--app-bottom-inset)]">
          <article className="mx-auto w-full max-w-[720px]">
            <div className="flat-sec">
              <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted">
                <span className="font-bold text-topic">{topicCategoryShort(categories, topic.category)}</span>
                {topic.sourceName !== "" && <span>{topic.sourceName}</span>}
                {topic.publishedOn !== "" && <span className="tabular-nums">{topic.publishedOn}</span>}
                <span className="tabular-nums">{jstTimeLabel(topic.fetchedAt)}に仕入れ</span>
              </p>
              <h2 id="topic-detail-title" className="mt-1 text-xl font-bold leading-snug [overflow-wrap:anywhere]">
                {topic.title}
              </h2>
              <TopicVisual topic={topic} className="mt-3" />
              <p className="mt-3.5 text-[0.9375rem] leading-loose [overflow-wrap:anywhere]">{topic.summary}</p>
            </div>

            {topic.excerpt && topic.excerpt !== topic.summary && (
              <div className="flat-sec">
                <h3 className="mb-1.5 text-xs font-bold tracking-[0.08em] text-muted">元記事の紹介文</h3>
                <p className="text-sm leading-relaxed [overflow-wrap:anywhere]">{topic.excerpt}</p>
              </div>
            )}

            <div className="flat-sec">
              <h3 className="mb-1.5 text-xs font-bold tracking-[0.08em] text-muted">秘書の一言</h3>
              <p className="border-l-[3px] border-border pl-2.5 text-sm leading-relaxed">{topic.lead}</p>
              {topic.url && (
                <a
                  href={topic.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mt-4 flex items-center justify-center gap-1.5 rounded-xl bg-accent px-4 py-3 text-sm font-bold text-accent-foreground"
                >
                  元の記事を読む
                  <ExternalArrow />
                </a>
              )}
              <p className="mt-2 text-[0.6875rem] leading-relaxed text-muted">
                要点と一言はモデルが記事から書いたものです。細部は元の記事で確かめてください。
              </p>
            </div>

            {others.length > 0 && (
              <div className="flat-sec">
                <h3 className="mb-1 text-xs font-bold tracking-[0.08em] text-muted">同じ出来事の他の記事</h3>
                <ul>
                  {others.map((other, index) => (
                    <li key={(other.url ?? other.title) + index} className="border-t border-border py-2.5 text-sm first:border-t-0">
                      {other.url ? (
                        <a href={other.url} target="_blank" rel="noopener noreferrer" className="underline decoration-muted underline-offset-[3px]">
                          {other.title}
                        </a>
                      ) : (
                        other.title
                      )}
                      {other.sourceName !== "" && <span className="block text-[0.6875rem] text-muted">{other.sourceName}</span>}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </article>
        </div>
      </div>
    </dialog>
  );
}
