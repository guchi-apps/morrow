"use client";

import { KIND_META } from "@/components/mail/flow-sheet";
import { itemsTotal } from "@/lib/mail/payment-receipt";
import type { ReceiptState } from "@/lib/mail/flow-record-core";
import type { Suggestion } from "@/lib/mail/suggest-core";
import { differingInvoiceAmount, registeredSummary } from "@/lib/mail/subscription-match-view";
import type { SubscriptionMatch } from "@/lib/mail/subscription-match-core";
import type { MailLinkRef } from "@/lib/mail/flow-group";
import { LINK_KIND_META, linkTargetLabel } from "@/lib/mail/link-core";
import { TASK_DATE_LABELS } from "@/lib/mail/task-date";
import { CARRIER_LABELS } from "@/lib/mail/tracking-link";
import { cn } from "@/lib/utils";

/** 提案の1行（#766）。押すとハーフモーダルが開く。分析と指示の返事（#784）の両方で使う。型だけをimportする。 */
export function FlowRowButton({ card, recommended, registered, receipt = null, match, linked = null, sameDay = null, onOpen }: { card: Suggestion; recommended: boolean; registered: boolean; receipt?: ReceiptState | null; match?: SubscriptionMatch; /** この「予定にする」に当たる紐づけ済みの予定・移動（#1411） */ linked?: MailLinkRef | null; /** 日付だけが合う紐づけ（#1429） */ sameDay?: MailLinkRef | null; onOpen: () => void }) {
  const meta = KIND_META[card.kind];
  const found = match?.status === "matched" ? match.matches : null;
  // Asset Managerに同じ項目（サブスク・家計簿の定期払い。#884・#896）があれば、読み取った値より登録内容を出す
  const preview = linked ? `紐づけ済み: ${linkTargetLabel(linked)}` : found?.length === 1 ? registeredSummary(found[0]) : cardPreview(card);
  const title =
    card.kind === "link"
      ? `既存の${LINK_KIND_META[card.fields.kind].label}に紐づける`
      : card.kind === "note"
        ? `${LINK_KIND_META[card.fields.kind].label}のメモに残す`
        : meta.title;
  const invoice = found?.length === 1 ? differingInvoiceAmount(card, found[0]) : null;
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-haspopup="dialog"
      className={cn(
        "flex w-full items-center gap-2.5 rounded-[10px] bg-background px-3 py-2.5 text-left transition-colors hover:bg-rail-active",
        recommended ? "border-2 border-accent" : "border border-border",
      )}
    >
      <span aria-hidden className="text-lg">
        {meta.icon}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex flex-wrap items-center gap-1.5 font-bold">
          {title}
          {recommended && <span className="rounded-full bg-accent px-2 py-0.5 text-[0.625rem] font-bold text-accent-foreground">おすすめ</span>}
          {registered && <span className="rounded-full bg-fair-surface px-2 py-0.5 text-[0.625rem] font-bold text-fair">{card.kind === "link" ? "紐づけ済み" : card.kind === "tracking" ? "タスクに追加済み" : card.kind === "note" ? "メモに保存済み" : card.kind === "reschedule" ? "日付を変更済み" : "登録済み"}</span>}
          {found && (
            <span className="rounded-full bg-fair-surface px-2 py-0.5 text-[0.625rem] font-bold text-fair">
              {found.length === 1 ? "定期払いに登録あり" : `定期払いに候補${found.length}件`}
              {/* 名前では見つからず金額だけで当てた回（#896）。同じものか確かめてもらう */}
              {match?.status === "matched" && match.by === "amount" && "（金額で照合）"}
              {match?.status === "matched" && match.by === "manual" && "（手動）"}
            </span>
          )}
          {!registered && receipt && <span className="rounded-full bg-accent-surface px-2 py-0.5 text-[0.625rem] font-bold text-accent">{receipt === "pending" ? "確認待ち" : "取り込み済み"}</span>}
        </span>
        {/* 定期払いの1行は次回予定まで読めるように折り返す（#1201） */}
        {preview && <span className={cn("opacity-85", found?.length === 1 ? "break-words" : "truncate")}>{preview}</span>}
        {invoice && <span className="text-xs font-bold text-amber-700 dark:text-amber-300">今回の請求 {invoice}（登録額と違います）</span>}
        {sameDay && <span className="break-words text-xs text-muted">同じ日に紐づけ済み: {linkTargetLabel(sameDay)}</span>}
        {card.reason && (
          <span className="text-[0.6875rem] text-muted">
            {card.reason}（確度 {card.confidence >= 0.75 ? "高" : card.confidence >= 0.45 ? "中" : "低"}）
          </span>
        )}
      </span>
      <span aria-hidden className="text-lg text-muted">
        ›
      </span>
    </button>
  );
}

/** 提案の行に出す、読み取った値の短い並び（「関西電力・7,842円・11/5」）。 */
function cardPreview(card: Suggestion): string {
  const day = (value: string | null) => (value ? `${Number(value.slice(5, 7))}/${Number(value.slice(8, 10))}` : null);
  const parts: (string | null)[] =
    card.kind === "payment"
      ? [
          card.fields.place,
          // 品目に分かれていれば件数（#781）。合計が無ければ品目の合計
          card.fields.items.length > 1 ? `${card.fields.items.length}品目` : card.fields.items[0]?.name || card.fields.name,
          (card.fields.amount ?? itemsTotal(card.fields.items)) !== null ? `${(card.fields.amount ?? itemsTotal(card.fields.items))!.toLocaleString("ja-JP")}円` : null,
          day(card.fields.date),
        ]
      : card.kind === "subscription"
        ? [card.fields.name, card.fields.amount !== null ? `${card.fields.amount.toLocaleString("ja-JP")}${card.fields.currency === "USD" ? "ドル" : "円"}` : null, card.fields.cycle === "YEARLY" ? "毎年" : "毎月"]
        : card.kind === "task"
          ? [card.fields.title, card.fields.due ? `期限 ${day(card.fields.due)}${card.fields.dueTime ? ` ${card.fields.dueTime}` : ""}` : null]
          : card.kind === "reschedule"
            ? [card.fields.title, `${TASK_DATE_LABELS[card.fields.field]} ${day(card.fields.from) ?? "なし"} → ${day(card.fields.date) ?? "未入力"}`]
          : card.kind === "tracking"
            ? [card.fields.carrier ? CARRIER_LABELS[card.fields.carrier] : null, card.fields.number]
            : card.kind === "link"
              ? [linkTargetLabel(card.fields)]
              : card.kind === "note"
                ? [linkTargetLabel(card.fields), card.fields.text.replace(/\n+/g, " / ")]
              : [card.fields.title, day(card.fields.date), card.fields.startTime ? `${card.fields.startTime}〜${card.fields.endTime ?? ""}` : null];
  return parts.filter((part): part is string => Boolean(part)).join("\u3000");
}
