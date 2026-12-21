"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";

import { FlowRowList } from "@/components/mail/flow-group";
import { MailChat } from "@/components/mail/mail-chat";
import { useTypewriter } from "@/components/mail/typewriter";
import { useFlowCards, type FlowRow } from "@/components/mail/use-flow-cards";
import { ANALYZE_RETRY_MS, shouldRetryAnalysis } from "@/lib/mail/analyze-retry";
import { isRegisteredByRecord, linkedScheduleFor, recommendedIndex, type MailLinkRef } from "@/lib/mail/flow-group";
import { TYPEWRITER_MAX_MS, elapsedLabel, splitVisible } from "@/lib/mail/typewriter-core";
import type { ReceiptState } from "@/lib/mail/flow-record-core";
import type { AnalyzedMail as Analysis } from "@/lib/mail/analyze-core";
import type { ImportantLink } from "@/lib/mail/body-links";
import { describeState, type UtilityBillState } from "@/lib/mail/utility-bill-core";
import { type BalanceCheck, type CardCheck } from "@/lib/mail/withdrawal-core";

/**
 * メールのAI分析（#766）。開いた時点で自動で要約と処理の提案を取り（`POST /api/mail/flow/analyze`。Codexは1回）、
 * 1枚のカードに並べる。提案の行には入力欄を出さず、押すとハーフモーダル（`FlowSheet`）が開く。
 * 以前の「📝 要約する」（#717）と「✨ このメールをどうする？」（#689）の2つのボタンを置き換えた。
 * `MailChat`（#1284）は、画面の下のチャット入力欄（#1341）と、カードの末尾の「このメールのチャット」を出す。Hermesのprofileの持ち主だけ。
 * 型だけをimportする（`*-core.ts` の値は読み込まない）。
 */


export function MailAnalysis({
  id,
  registeredKinds,
  registeredKeys = [],
  receiptState = null,
  links = [],
  chatEnabled = false,
  header,
}: {
  id: string;
  registeredKinds: string[];
  registeredKeys?: string[];
  receiptState?: ReceiptState | null;
  /** このメールに紐づけ済みの予定・移動・タスク（#1029・#1411） */
  links?: MailLinkRef[];
  /** Hermesのチャットで頼む入口を出すか（profileの持ち主だけ。#1284） */
  chatEnabled?: boolean;
  /** チャットへ移る間に出す添付カードの中身（#1356） */
  header: { subject: string; from: string };
}) {
  const [loading, setLoading] = useState(true);
  const [waiting, setWaiting] = useState<"busy" | "network" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Analysis | null>(null);
  /** 新しく作られた結果だけ文字送りする（記憶から返った結果は即表示。#838）。`runId` は結果ごとの鍵。 */
  const [animate, setAnimate] = useState(false);
  const [runId, setRunId] = useState(0);
  /** 保存した分析を出しているか（あとから作った予定・移動が候補に入っていないことを案内する。#1411） */
  const [stored, setStored] = useState(false);
  const [rowIds, setRowIds] = useState<string[]>([]);
  const [balance, setBalance] = useState<BalanceCheck | null>(null);
  const [balanceBusy, setBalanceBusy] = useState(false);
  const [balanceError, setBalanceError] = useState<string | null>(null);
  /** メールの確定額とAsset Managerのカード引き落とし見込みの突き合わせ（#910） */
  const [card, setCard] = useState<CardCheck | null>(null);
  const [cardBusy, setCardBusy] = useState(false);
  const [cardError, setCardError] = useState<string | null>(null);
  /** 電気・ガスの請求のクラシオへの反映の状態（#1100） */
  const [utilityBill, setUtilityBill] = useState<UtilityBillState | null>(null);
  const flow = useFlowCards(id, links);
  // 同じ種類の行が複数あるかで、登録済みの見分け方を変える（#1051。`isRegisteredByRecord()`）
  const cards = rowIds.flatMap((rowId) => (flow.rows[rowId] ? [flow.rows[rowId].card] : []));
  const { replace } = flow;
  const controller = useRef<AbortController | null>(null);

  /** 引き落としの確認の結果を反映する。残高の判定は画面に出さない（Asset Manager側で確認できるため。#978）。 */
  const showBalance = useCallback(
    (check: BalanceCheck | null) => {
      setBalance(check);
    },
    [],
  );

  const confirmCard = useCallback(async (cardId?: number) => {
    setCardBusy(true);
    setCardError(null);
    try {
      const response = await fetch("/api/mail/flow/card-confirm", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id, cardId }) });
      const data = (await response.json().catch(() => null)) as { card?: CardCheck; error?: string } | null;
      if (!response.ok || !data?.card) setCardError(data?.error ?? `登録できませんでした（HTTP ${response.status}）。`);
      else setCard(data.card);
    } catch {
      setCardError("登録できませんでした（通信できませんでした）。結果が分からないので、画面を開き直して確かめてください。");
    } finally {
      setCardBusy(false);
    }
  }, [id]);

  const recheck = useCallback(async (account?: string) => {
    setBalanceBusy(true);
    setBalanceError(null);
    try {
      const response = await fetch("/api/mail/flow/balance", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id, account }) });
      const data = (await response.json().catch(() => null)) as { balance?: BalanceCheck | null; card?: CardCheck | null; error?: string } | null;
      if (!response.ok || !data) setBalanceError(data?.error ?? `確認できませんでした（HTTP ${response.status}）。`);
      else {
        showBalance(data.balance ?? null);
        setCard(data.card ?? null);
        // 取り直した見込みに、前の登録の失敗を残さない（#1542）
        setCardError(null);
      }
    } catch {
      setBalanceError("確認できませんでした（通信できませんでした）。");
    } finally {
      setBalanceBusy(false);
    }
  }, [id, showBalance]);

  /** 結果を画面へ反映する。中断された回（別の取得に置き換わった・画面を離れた）は何もしない。 */
  const apply = useCallback(
    (abort: AbortController, outcome: AnalyzeResponse) => {
      if (abort.signal.aborted || controller.current !== abort) return;
      setLoading(false);
      setWaiting(null);
      if (!outcome.ok) {
        setError(outcome.error);
        return;
      }
      const { summary, suggest, withdrawal, utilityBill: billBody, links, subjectJa, utilityBillState: billState, balance: check, card: cardCheck } = outcome.value;
      setError(null);
      setResult({ summary, suggest, withdrawal, utilityBill: billBody, links, subjectJa });
      setUtilityBill(billState ?? null);
      setAnimate(!outcome.value.cached);
      setStored(outcome.value.cached);
      setRunId((n) => n + 1);
      showBalance(check);
      setCard(cardCheck ?? null);
      setCardError(null);
      // おすすめを先頭に並べる（同じ種類が複数あれば、印は先頭の1行だけ。#1051）
      const sorted = [...suggest.suggestions].sort((a, b) => Number(b.kind === suggest.recommended) - Number(a.kind === suggest.recommended));
      const pick = recommendedIndex(sorted, suggest.recommended);
      const next: Record<string, FlowRow> = {};
      sorted.forEach((card, index) => (next[`a-${index}`] = { card, recommended: index === pick }));
      replace("a-", next);
      setRowIds(Object.keys(next));
    },
    [replace, showBalance],
  );

  const start = useCallback(
    (refresh: boolean) => {
      controller.current?.abort();
      const abort = new AbortController();
      controller.current = abort;
      void requestAnalysis(id, refresh, abort.signal, (reason) => {
        if (!abort.signal.aborted) setWaiting(reason);
      }).then((outcome) => apply(abort, outcome));
      return abort;
    },
    [id, apply],
  );

  useEffect(() => {
    // 初回は最初から読み込み中（loadingの初期値）。effectの中では同期にsetStateしない
    const abort = start(false);
    return () => abort.abort();
  }, [start]);

  // 別アプリから戻ったとき、分析中なら通信を張り直す（止まったままのfetchを待たない。#840）。
  // サーバーの分析は続いているので、取り直しは走っている1回か保存済みの結果を拾う。
  const loadingRef = useRef(true);
  useEffect(() => {
    loadingRef.current = loading;
  }, [loading]);
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible" && loadingRef.current) start(false);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [start]);

  const reanalyze = () => {
    setLoading(true);
    setError(null);
    start(true);
  };
  const registeredOf = (card: FlowRow["card"]) =>
    card.kind === "link"
      ? links.some((l) => l.kind === card.fields.kind && l.targetId === card.fields.targetId)
      : linkedScheduleFor(card, links) !== null || isRegisteredByRecord(card, cards, registeredKinds, registeredKeys);
  const staleEvent = stored && cards.some((card) => card.kind === "event" && !registeredOf(card));

  return (
    <section aria-label="AIの分析" aria-busy={loading} className="flat-sec flex flex-col gap-2 text-xs leading-relaxed">
      <div className="flex items-center justify-between gap-2">
        <p className="text-[0.6875rem] text-muted">
          ✨ AIの分析
          {loading
            ? waiting === "busy"
              ? "　前のAIの処理が終わるのを待っています…"
              : waiting === "network"
                ? "　通信が戻るのを待っています…"
              : "　本文を読んでいます…（30秒ほどかかることがあります）"
            : "（本文を読んで作成。外れることがあります）"}
        </p>
        {!loading && (
          <button
            type="button"
            onClick={reanalyze}
            className="shrink-0 rounded-[9px] border border-border bg-background px-2.5 py-1 text-[0.6875rem] font-bold transition-colors hover:bg-rail-active"
          >
            ↻ 分析し直す
          </button>
        )}
      </div>

      {loading && (
        <p role="status" className="flex flex-wrap items-center gap-1.5 text-[0.6875rem]">
          {waiting === "busy" ? (
            <span className="rounded-full bg-rail-active px-2.5 py-0.5 font-bold text-muted">前のAIの処理を待っています</span>
          ) : waiting === "network" ? (
            <span className="rounded-full bg-rail-active px-2.5 py-0.5 font-bold text-muted">通信を待っています（分析は続いています）</span>
          ) : (
            <ElapsedChip />
          )}
        </p>
      )}

      {loading && (
        <div aria-hidden className="flex flex-col gap-2 py-1">
          <div className="h-2.5 w-[92%] animate-pulse rounded bg-rail-active" />
          <div className="h-2.5 w-[70%] animate-pulse rounded bg-rail-active" />
          <div className="mt-1 h-10 w-full max-w-[420px] animate-pulse rounded-[10px] bg-rail-active" />
        </div>
      )}

      {!loading && error && (
        <p role="alert" className="rounded-[10px] border border-danger/30 bg-danger-surface px-3 py-2 text-danger">
          {error}
        </p>
      )}

      {!loading && result && (
        <>
          <SummaryReveal summary={result.summary.summary} points={result.summary.points} animate={animate} resetKey={runId} />

          {result.links.length > 0 && <ImportantLinks links={result.links} />}

          {utilityBill && <UtilityBillNotice state={utilityBill} />}

          {balance && (
            <BalanceCard
              check={balance}
              busy={balanceBusy}
              error={balanceError}
              onRecheck={(account) => void recheck(account)}
              card={card}
              cardBusy={cardBusy}
              cardError={cardError}
              onConfirmCard={(cardId) => void confirmCard(cardId)}
            />
          )}

          <div className={`border-t border-border pt-2 ${animate ? "analysis-reveal" : ""}`} style={animate ? ({ "--reveal-delay": `${TYPEWRITER_MAX_MS}ms` } as React.CSSProperties) : undefined}>
            <p className="mb-1.5 text-[0.6875rem] text-muted">おすすめの処理</p>
            {staleEvent && (
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-border px-2.5 py-2 text-[0.6875rem] text-muted">
                <span>保存した分析です。あとから作った予定・移動は、分析し直すと紐づけの候補に出ます。</span>
                <button type="button" onClick={reanalyze} className="shrink-0 rounded-[9px] border border-border bg-background px-2.5 py-1 font-bold text-foreground transition-colors hover:bg-rail-active">
                  ↻ 分析し直す
                </button>
              </div>
            )}
            {rowIds.length === 0 ? (
              <p className="text-muted">このメールには、とくに必要な処理は見つかりませんでした。</p>
            ) : (
              <FlowRowList
                key={runId}
                rowIds={rowIds}
                flow={flow}
                registeredOf={(row) => registeredOf(row.card)}
                receiptOf={(row) => (row.card.kind === "payment" ? receiptState : null)}
              />
            )}
          </div>
        </>
      )}

      {chatEnabled && <MailChat id={id} header={header} kinds={cards.map((card) => card.kind)} />}

      {flow.sheet}
    </section>
  );
}

/** 「AIが分析中 N秒」。秒のタイマーはここに閉じる（親の `MailChat`・シートを毎秒再描画しない。#838）。 */
function ElapsedChip() {
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    const started = Date.now();
    const timer = setInterval(() => setElapsed((Date.now() - started) / 1000), 1000);
    return () => clearInterval(timer);
  }, []);
  return <span className="rounded-full bg-accent px-2.5 py-0.5 font-bold text-on-accent">AIが分析中 {elapsedLabel(elapsed)}</span>;
}

/** 重要なリンク（#1276）。行き先を確かめられるようにドメインを添える。押したときだけ新しいタブで開く。 */
function ImportantLinks({ links }: { links: ImportantLink[] }) {
  return (
    <div className="flex flex-col gap-1.5 border-t border-border pt-2">
      <p className="text-[0.6875rem] text-muted">🔗 重要なリンク</p>
      {links.map((link) => (
        <a
          key={link.url}
          href={link.url}
          target="_blank"
          rel="noopener noreferrer nofollow"
          referrerPolicy="no-referrer"
          className="flex max-w-[520px] items-center gap-2.5 rounded-[10px] border border-border px-3 py-2 transition-colors hover:bg-rail-active"
        >
          <span className="min-w-0">
            <span className="block font-bold text-accent">{link.label}</span>
            <span className="block break-all text-[0.6875rem] text-muted">
              {link.host}
              {link.url.startsWith("http:") && "（暗号化なし）"}
            </span>
          </span>
          <span aria-hidden className="ml-auto text-base text-accent">
            ↗
          </span>
        </a>
      ))}
    </div>
  );
}

/** 要約と要点の文字送り（#838）。`animate` が偽なら最初から全部出す。 */
function SummaryReveal({ summary, points, animate, resetKey }: { summary: string; points: string[]; animate: boolean; resetKey: number }) {
  const parts = [summary, ...points];
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const shown = useTypewriter(total, animate, resetKey);
  const [head, ...rest] = splitVisible(parts, shown);
  const typing = animate && shown < total;
  const lastIndex = rest.findLastIndex((text) => text !== "");
  return (
    <div>
      <p>
        {head}
        {typing && lastIndex < 0 && <span aria-hidden className="analysis-caret ml-px inline-block h-[1em] w-0.5 bg-accent align-text-bottom" />}
      </p>
      {points.length > 0 && (
        <ul className="mt-1 list-disc pl-4">
          {rest.map((text, index) =>
            text === "" ? null : (
              <li key={index}>
                {text}
                {typing && index === lastIndex && <span aria-hidden className="analysis-caret ml-px inline-block h-[1em] w-0.5 bg-accent align-text-bottom" />}
              </li>
            ),
          )}
        </ul>
      )}
    </div>
  );
}

type AnalyzeResponse = { ok: true; value: Analysis & { utilityBillState: UtilityBillState | null; balance: BalanceCheck | null; card: CardCheck | null; cached: boolean } } | { ok: false; error: string };

/** 分析を取りに行く。別のメールを分析中（429）なら待って取り直す。中断されたら「中断」として返す（画面には出さない）。 */
async function requestAnalysis(id: string, refresh: boolean, signal: AbortSignal, onWaiting: (reason: "busy" | "network") => void): Promise<AnalyzeResponse> {
  const aborted: AnalyzeResponse = { ok: false, error: "中断しました。" };
  for (let attempt = 0; ; attempt++) {
    let status: number | "network";
    let data: (Analysis & { utilityBillState?: UtilityBillState | null; balance?: BalanceCheck | null; card?: CardCheck | null; cached?: boolean; error?: string }) | null = null;
    try {
      const response = await fetch("/api/mail/flow/analyze", {
        method: "POST",
        headers: { "content-type": "application/json" },
        // 取り直し（2回目以降）は分析し直さない。サーバーは走っている1回か保存済みの結果を返す（#840）
        body: JSON.stringify({ id, refresh: refresh && attempt === 0 }),
        signal,
      });
      status = response.status;
      data = (await response.json().catch(() => null)) as (Analysis & { balance?: BalanceCheck | null; card?: CardCheck | null; cached?: boolean; error?: string }) | null;
      if (response.ok && data?.summary && data.suggest) return { ok: true, value: { summary: data.summary, suggest: data.suggest, withdrawal: data.withdrawal ?? null, utilityBill: data.utilityBill ?? null, links: data.links ?? [], subjectJa: data.subjectJa ?? null, utilityBillState: data.utilityBillState ?? null, balance: data.balance ?? null, card: data.card ?? null, cached: data.cached === true } };
    } catch {
      // 別アプリへ移るなどで通信だけが途切れた。サーバーの分析は続いているので取り直す
      if (signal.aborted) return aborted;
      status = "network";
    }
    if (shouldRetryAnalysis(status, attempt)) {
      // 前に開いたメールの分析が終わるのを待つ（429。利用者ごとに同時1件）／通信の復帰を待つ
      onWaiting(status === "network" ? "network" : "busy");
      await new Promise((resolve) => setTimeout(resolve, ANALYZE_RETRY_MS));
      if (signal.aborted) return aborted;
      continue;
    }
    if (status === "network") return { ok: false, error: "分析できませんでした（通信できませんでした）。" };
    return { ok: false, error: data?.error ?? `分析できませんでした（HTTP ${status}）。` };
  }
}

const yen = (n: number) => `¥${n.toLocaleString("ja-JP")}`;

/**
 * 引き落としの確認（#842・#910）。メールの確定額をAsset Managerのカード引き落とし見込みへ反映する欄だけを出す。
 * 引き落とし前の残高の判定は、Asset Manager側で確認できるため画面には出さない（#978。#963で足した「②残高」と口座選択を外した）。
 */
function BalanceCard({
  check,
  busy,
  error,
  onRecheck,
  card,
  cardBusy,
  cardError,
  onConfirmCard,
}: {
  check: BalanceCheck;
  busy: boolean;
  error: string | null;
  onRecheck: (account?: string) => void;
  card: CardCheck | null;
  cardBusy: boolean;
  cardError: string | null;
  onConfirmCard: (cardId?: number) => void;
}) {
  return (
    <div className="flex flex-col gap-2 border-t border-border pt-2" aria-label="引き落としの確認">
      <p className="text-[0.6875rem] text-muted">🏦 引き落とし（メールの確定額）</p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 tabular-nums">
        <dt className="text-muted">引き落とし額</dt>
        <dd className="text-right">{yen(check.amount)}{check.payee ? `（${check.payee}）` : ""}</dd>
        <dt className="text-muted">引き落とし日</dt>
        <dd className="text-right">{check.date ?? "メールに記載なし"}</dd>
      </dl>

      <section className="flex flex-col gap-1.5 rounded-[10px] border border-border px-3 py-2" aria-label="Asset Managerの引き落とし見込み">
        <h3 className="text-xs font-bold">Asset Managerの引き落とし見込みへ反映</h3>
        <p className="text-[0.6875rem] text-muted">
          {card?.status === "choose"
            ? "メールの額は確定額です。選んだカードのAsset Managerの見込みを確定額に置き換えます。"
            : "メールの額は確定額です。「メールの額で登録」でAsset Managerの見込みを確定額に置き換えます。"}
        </p>
        <CardMatch card={card} mailAmount={check.amount} busy={cardBusy} error={cardError} onConfirm={onConfirmCard} />
        {card?.status === "unknown" && (
          <div>
            <button
              type="button"
              disabled={busy}
              onClick={() => onRecheck()}
              className="rounded-[9px] border border-border bg-background px-2.5 py-1 text-[0.6875rem] font-bold transition-colors hover:bg-rail-active disabled:opacity-60"
            >
              {busy ? "取得しています…" : "↻ 見込みを取得し直す"}
            </button>
          </div>
        )}
      </section>

      {error && (
        <p role="alert" className="text-danger">
          {error}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={() => onRecheck()}
          className="rounded-[9px] border border-border bg-background px-2.5 py-1 text-[0.6875rem] font-bold transition-colors hover:bg-rail-active disabled:opacity-60"
        >
          {busy ? "確認しています…" : "↻ 確認し直す"}
        </button>
      </div>
    </div>
  );
}

/** Asset Managerのカード引き落とし見込みとの食い違い（#910）。押したときだけメールの額で上書きする（Asset Managerには見込みへ戻す操作がある）。 */
function CardMatch({ card, mailAmount, busy, error, onConfirm }: { card: CardCheck | null; mailAmount: number; busy: boolean; error: string | null; onConfirm: (cardId?: number) => void }) {
  if (!card) return <p className="text-[0.6875rem] text-muted">メールに引き落とし日が無いため、見込みと突き合わせられません。</p>;
  if (card.status === "unknown") return <p className="text-danger">{card.reason}</p>;
  if (card.status === "none") return <p className="text-[0.6875rem] text-muted">{card.reason}</p>;
  if (card.status === "choose") return <CardPicker check={card} busy={busy} error={error} onConfirm={onConfirm} />;
  if (card.status === "match") {
    // 額は同じでも Asset Manager では推計のまま。確定額として記録できるようにする（#1196）
    return (
      <div className="flex flex-col gap-1.5" aria-label="カード引き落とし見込みと一致">
        <p className="text-[0.6875rem] text-muted">
          Asset Managerの見込み（{card.cardName}・{card.paymentDate}）はメールの額{yen(card.amount)}と一致しています。確定額として登録すると、見込みが「確定」になります。
        </p>
        <div>
          <button
            type="button"
            disabled={busy}
            onClick={() => onConfirm()}
            className="rounded-[9px] border border-border bg-background px-2.5 py-1 text-[0.6875rem] font-bold transition-colors hover:bg-rail-active disabled:opacity-60"
          >
            {busy ? "登録しています…" : "確定額として登録"}
          </button>
        </div>
        {error && (
          <p role="alert" className="text-danger">
            {error}
          </p>
        )}
      </div>
    );
  }
  if (card.status === "confirmed") {
    return (
      <p className="text-[0.6875rem] text-emerald-700 dark:text-emerald-300">
        ✓ Asset Managerの見込み（{card.cardName}・{card.paymentDate}）をメールの額{yen(card.amount)}で登録済みです。
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-1.5 rounded-[10px] border border-amber-500/40 bg-amber-500/10 px-3 py-2" aria-label="カード引き落とし見込みとの食い違い">
      <p className="font-bold text-amber-700 dark:text-amber-300">Asset Managerの見込みと額が違います</p>
      <p className="tabular-nums">
        {card.cardName}・{card.paymentDate}：見込み{yen(card.displayedAmount)}{card.source === "confirmed" ? "（別のメールの確定額）" : ""} → メール{yen(mailAmount)}
      </p>
      <div>
        <button
          type="button"
          disabled={busy}
          onClick={() => onConfirm()}
          className="rounded-[9px] bg-accent px-3 py-1.5 text-xs font-bold text-accent-foreground transition-opacity disabled:opacity-60"
        >
          {busy ? "登録しています…" : "メールの額で登録"}
        </button>
      </div>
      {error && (
        <p role="alert" className="text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

/** カードが1枚に決まらないときの選択（#1538）。最初は何も選ばず、押すボタンにカード名を出す。 */
function CardPicker({ check, busy, error, onConfirm }: { check: Extract<CardCheck, { status: "choose" }>; busy: boolean; error: string | null; onConfirm: (cardId: number) => void }) {
  const name = useId();
  const [picked, setPicked] = useState<number | null>(null);
  const selected = check.choices.find((c) => c.cardId === picked) ?? null;
  return (
    <div className="flex max-w-[520px] flex-col gap-1.5">
      <fieldset disabled={busy} className="flex flex-col gap-1.5">
        <legend className="mb-1.5 font-bold">{check.paymentDate}の見込みが複数あります。どのカードですか？</legend>
        {check.choices.map((choice) => {
          const diff = check.mailAmount - choice.billedAmountJpy;
          return (
            <label
              key={choice.cardId}
              className="flex min-h-[52px] cursor-pointer items-center gap-2.5 rounded-[10px] border border-border px-3 py-2 transition-colors hover:bg-rail-active has-[:checked]:border-accent has-[:checked]:bg-rail-active"
            >
              <input type="radio" name={name} checked={picked === choice.cardId} onChange={() => setPicked(choice.cardId)} className="h-4 w-4 shrink-0 accent-[var(--accent)]" />
              <span className="min-w-0 flex-1">
                <span className="block font-bold">{choice.cardName}</span>
                <span className="flex flex-wrap items-center gap-1 text-[0.6875rem]">
                  {choice.confirmed && <span className="rounded-full border border-amber-500/60 px-1.5 font-bold text-amber-700 dark:text-amber-300">別のメールの確定額</span>}
                  {diff === 0 ? (
                    <span className="rounded-full border border-emerald-600/60 px-1.5 font-bold text-emerald-700 dark:text-emerald-300">メールと同額</span>
                  ) : (
                    <span className="text-muted">
                      メールとの差 {diff > 0 ? "+" : "−"}
                      {yen(Math.abs(diff))}
                    </span>
                  )}
                </span>
              </span>
              <span className="whitespace-nowrap text-right tabular-nums">
                <span className="block text-[0.6875rem] text-muted">引き落とし予定</span>
                <span className="block font-bold">{yen(choice.billedAmountJpy)}</span>
              </span>
            </label>
          );
        })}
      </fieldset>
      <div>
        <button
          type="button"
          disabled={busy || !selected}
          onClick={() => selected && onConfirm(selected.cardId)}
          className="rounded-[9px] bg-accent px-3 py-1.5 text-left text-xs font-bold text-accent-foreground transition-opacity disabled:opacity-60"
        >
          {busy ? "登録しています…" : selected ? `「${selected.cardName}」にメールの額で登録` : "カードを選んでください"}
        </button>
      </div>
      {error && (
        <p role="alert" className="text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

/** 電気・ガスの請求のクラシオへの反映の状態（#1100）。 */
function UtilityBillNotice({ state }: { state: UtilityBillState }) {
  const view = describeState(state);
  const tone = view.tone === "ok" ? "border-border bg-rail-active text-foreground" : view.tone === "warn" ? "border-danger/30 bg-danger-surface text-danger" : "border-border text-muted";
  return (
    <p role="status" className={`rounded-[10px] border px-3 py-2 ${tone}`}>
      <span aria-hidden>{view.tone === "ok" ? "✅ " : view.tone === "warn" ? "⚠️ " : "ℹ️ "}</span>
      {view.text}
    </p>
  );
}
