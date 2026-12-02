"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { PendingCard as MemoryReviewCard } from "@/components/hermes/memory-card";
import { PendingCard as SkillReviewCard } from "@/components/hermes/skill-card";
import { dropResolved, mergeReviews, resolveReview, type ChatReview, type ReviewFetch } from "@/lib/hermes/review-list";

/**
 * チャット画面の、記憶・スキルの確認カード（#1354）。カードの中身は記憶・スキルの画面と同じもの（`PendingCard`）。
 * 開いたとき・返答が終わったとき・アプリへ戻ったときに確認待ちを取り直す。
 */
export function ChatReviews({ running, onLayout }: { running: boolean; onLayout: () => void }) {
  const [reviews, setReviews] = useState<ChatReview[]>([]);
  const [error, setError] = useState<string | null>(null);
  // 後から始めた取り直しがあれば、先の応答は捨てる
  const latestRef = useRef(0);

  const reload = useCallback(async () => {
    const request = ++latestRef.current;
    let fetched: ReviewFetch = { memories: null, skills: null };
    let failure: string | null = "通信できませんでした。";
    try {
      const response = await fetch("/api/hermes/reviews", { cache: "no-store" });
      const data = (await response.json().catch(() => null)) as (Partial<ReviewFetch> & { error?: string | null }) | null;
      if (response.ok && data) {
        fetched = { memories: data.memories ?? null, skills: data.skills ?? null };
        failure = data.error ?? null;
      } else {
        failure = data?.error ?? "取得できませんでした。";
      }
    } catch {
      // 通信の失敗は上の既定の文言
    }
    if (request !== latestRef.current) return;
    setError(failure);
    setReviews((current) => mergeReviews(current, fetched));
  }, []);

  // 開いたときと、返答が終わったとき。指示を送ったら、結果を出し終えたカードは片付ける
  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (running) setReviews(dropResolved);
      else void reload();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [running, reload]);

  useEffect(() => {
    const again = () => {
      if (document.visibilityState !== "hidden") void reload();
    };
    document.addEventListener("visibilitychange", again);
    window.addEventListener("online", again);
    return () => {
      document.removeEventListener("visibilitychange", again);
      window.removeEventListener("online", again);
    };
  }, [reload]);

  useEffect(onLayout, [reviews, error, onLayout]);

  return (
    <>
      {reviews.map((review) => {
        const chat = {
          resolved: review.resolved,
          onDone: (action: "approve" | "discard") => setReviews((current) => resolveReview(current, review.key, action)),
          onGone: () => void reload(),
        };
        return (
          <div key={review.key} className="w-full max-w-[560px] self-start">
            {review.kind === "memory" ? <MemoryReviewCard memory={review.memory} chat={chat} /> : <SkillReviewCard skill={review.skill} chat={chat} />}
          </div>
        );
      })}
      {error && (
        <p role="status" className="flex flex-wrap items-center gap-2 text-xs text-muted">
          記憶・スキルの確認待ちを取得できませんでした: {error}
          <button type="button" onClick={() => void reload()} className="rounded-md border border-border bg-background px-2 py-0.5 text-foreground">
            読み込み直す
          </button>
        </p>
      )}
    </>
  );
}
