"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";

import type { MailLinkRef } from "@/lib/mail/flow-group";
import { LINK_KIND_META, linkTargetLabel, type CalendarChoice } from "@/lib/mail/link-core";
import { FLOW_APP_LINKS, linkAppUrl, taskOpenUrl, taskOpensInApp } from "@/lib/mail/app-links";
import { RECEIVED_DATE_NOTE, itemsTotal, paymentBlocker } from "@/lib/mail/payment-receipt";
import type { NoteFields, PaymentFields, Suggestion, SuggestKind } from "@/lib/mail/suggest-core";
import { ASSET_MANAGER_SUBSCRIPTIONS_URL, subscriptionLink } from "@/lib/mail/subscription-link";
import type { RegisteredSubscription, SubscriptionMatch } from "@/lib/mail/subscription-match-core";
import { differingInvoiceAmount, registeredDetails, registeredSummary } from "@/lib/mail/subscription-match-view";
import { TASK_DATE_LABELS } from "@/lib/mail/task-date";
import { CARRIERS, CARRIER_LABELS, trackingBlocker, trackingUrl, type TrackingFields } from "@/lib/mail/tracking-link";
import { NoteSection } from "@/components/mail/note-section";
import { TrackingTaskSection, type TrackingTaskTarget } from "@/components/mail/tracking-task-section";
import { cn } from "@/lib/utils";

/**
 * 提案を押したときのハーフモーダル（#766）。AIが読み取った値を入れた入力欄を出し、直して登録できる。
 * 登録の経路は以前のカード（#689）と同じ `/api/mail/flow/apply`（サーバーが値を検証し直す）。
 * 下の「○○を開く」は記録の持ち主のアプリを開くだけで、入力値は引き継がない（サブスクは主ボタンが値を載せて開く。#709）。
 * **家計簿は入力欄を持たない**（#781）。読み取った値を見せるだけで、主ボタンが確認待ちのレシートを作ってAsset Managerのレシート編集画面を開く。
 * 品目・カテゴリ・メモ・確定はAsset Managerで行う。
 * 型だけをimportする（`suggest-core.ts` はサーバー専用の依存を持つため、値は読み込まない）。
 */

export const KIND_META: Record<SuggestKind, { icon: string; title: string; run: string }> = {
  payment: { icon: "🧾", title: "家計簿へ取り込む", run: "Asset Managerで入力する ↗" },
  subscription: { icon: "🔁", title: "サブスクを確認する（Asset Managerで）", run: "Asset Managerのサブスク一覧を開く ↗" },
  task: { icon: "📌", title: "タスクにする", run: "タスクを作る" },
  event: { icon: "📅", title: "予定にする", run: "予定を登録する" },
  tracking: { icon: "📦", title: "発送状況を追跡する", run: "追跡ページを開く ↗" },
  link: { icon: "🔗", title: "既存の予定・移動・タスクに紐づける", run: "紐づける" },
  note: { icon: "📝", title: "移動・予定のメモに残す", run: "メモに追記する" },
  reschedule: { icon: "🗓️", title: "タスクの日付を変更", run: "日付を変更する" },
};

/** `href` は家計簿だけ: 作った（取り込み済みの）レシートの編集画面。自動で開けなかったときのリンクにする（#781）。 */
import type { ReceiptState } from "@/lib/mail/flow-record-core";
export type CardResult = { text: string; error: boolean; done: boolean; /** 家計簿の確認待ち（pending）・取り込み済み（duplicate）。確定したかは分からないので、doneのまま行は「登録済み」にしない（#821） */ receipt?: ReceiptState; href?: string };

type Props = {
  mailId: string;
  card: Suggestion | null;
  /** タスクのシートで「追跡番号もメモに入れる」を出すときの番号（同じメールの追跡の提案。#1211）。 */
  attachable: TrackingFields | null;
  attach: boolean;
  onToggleAttach: (on: boolean) => void;
  onAppendTracking: (target: TrackingTaskTarget) => void;
  onCreateTrackingTask: (title: string, planned: string | null) => void;
  recommended: boolean;
  outcome: CardResult | undefined;
  /** サブスク提案のAsset Managerとの照合結果（#884）。未取得はundefined。 */
  match?: SubscriptionMatch;
  /** 定期払いの紐づけを手で変える（#1130）。数＝その定期払い・null＝紐づけなし・"auto"＝自動へ戻す。失敗の文言（成功はnull）を返す。 */
  onChangeLink?: (subscriptionId: number | null | "auto") => Promise<string | null>;
  /** 予定の保存先の候補（#908）。null は未取得・取得できなかった。 */
  calendars?: CalendarChoice[] | null;
  /** 「予定にする」に当たる紐づけ済みの予定・移動（#1411）。あるときは作成の入力を出さない。 */
  linked?: MailLinkRef | null;
  /** 日付だけが合う紐づけ（#1429）。登録はそのままでき、注記だけ出す。 */
  sameDay?: MailLinkRef | null;
  running: boolean;
  onEdit: (kind: SuggestKind, key: string, value: string) => void;
  /** メモの提案（#1435）の書き込み先・内容の変更。 */
  onPatchNote: (fields: Partial<NoteFields>) => void;
  onRun: (card: Suggestion) => void;
  onOpenSubscription: (card: Suggestion) => void;
  onClose: () => void;
};

// date・time はiOSのネイティブ表示で他より大きく描かれるので、高さ・最小幅・appearance を揃える（#908）
const input = "box-border h-10 w-full min-w-0 appearance-none rounded-lg border border-border bg-background px-2.5 py-2 text-sm [&::-webkit-date-and-time-value]:text-left";
const textarea = "w-full min-w-0 rounded-lg border border-border bg-background px-2.5 py-2 text-sm";

const yen = (value: number) => `${value.toLocaleString("ja-JP")}円`;

/** 家計簿の読み取り結果（入力欄ではない。#781）。 */
function PaymentSummary({ fields }: { fields: PaymentFields }) {
  const total = fields.amount ?? itemsTotal(fields.items);
  const when = fields.date ? `${fields.date.replaceAll("-", "/")}${fields.time ? ` ${fields.time}` : ""}` : null;
  const dim = "text-muted";
  return (
    <div className="flex flex-col gap-2.5">
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-[0.8125rem]">
        <dt className="text-xs text-muted">支払先</dt>
        <dd className={cn("min-w-0 break-words", !fields.place && dim)}>{fields.place ?? "読み取れませんでした"}</dd>
        <dt className="text-xs text-muted">日時</dt>
        <dd className={cn(!when && "text-danger")}>
          {when ?? "読み取れませんでした"}
          {when && fields.dateEstimated && <span className="block text-[0.6875rem] text-muted">{RECEIVED_DATE_NOTE}</span>}
        </dd>
        {fields.usage && (
          <>
            <dt className="text-xs text-muted">使用量</dt>
            <dd>{fields.usage}</dd>
          </>
        )}
      </dl>
      <div className="rounded-[10px] border border-border px-2.5 py-2 text-[0.8125rem]">
        {fields.items.length > 0 ? (
          <ul>
            {fields.items.map((item, index) => (
              <li key={index} className="flex justify-between gap-3 py-1">
                <span className="min-w-0 break-words">
                  {item.name}
                  {item.quantity !== null && item.quantity !== 1 && <span className="text-muted">（×{item.quantity}）</span>}
                </span>
                <span className="shrink-0 tabular-nums">{yen(item.amount)}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className={cn("py-1 break-words", !fields.name && dim)}>{fields.name || "品目を読み取れませんでした"}</p>
        )}
        <p className="mt-1 flex justify-between gap-3 border-t border-border pt-1.5 font-bold">
          <span>合計</span>
          <span className={cn("tabular-nums", total === null && dim)}>
            {total !== null ? yen(total) : fields.originalAmount !== null ? `${fields.originalCurrency} ${fields.originalAmount}（円は未換算）` : "読み取れませんでした"}
          </span>
        </p>
      </div>
      {fields.amount !== null && fields.items.length > 0 && itemsTotal(fields.items) !== fields.amount && (
        <p className="text-[0.6875rem] text-muted">品目の合計（{yen(itemsTotal(fields.items)!)}）が合計と合いません。Asset Managerで直してください。</p>
      )}
    </div>
  );
}

function Field({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <label className={cn("flex min-w-0 flex-col gap-1 text-[0.6875rem] text-muted", className)}>
      {label}
      {children}
    </label>
  );
}

/** 日付＋時刻の任意入力。「未設定にする」で日付と時刻をまとめて空に戻す（#1021） */
function OptionalDateTime({ label, dateKey, timeKey, fields, onEdit }: { label: string; dateKey: string; timeKey: string; fields: Record<string, unknown>; onEdit: (key: string, value: string) => void }) {
  const date = String(fields[dateKey] ?? "");
  const time = String(fields[timeKey] ?? "");
  return (
    <div className="col-span-2 flex min-w-0 flex-col gap-1 text-[0.6875rem] text-muted">
      <div className="flex items-center justify-between">
        <span>{label}</span>
        <button
          type="button"
          disabled={date === "" && time === ""}
          onClick={() => {
            onEdit(dateKey, "");
            onEdit(timeKey, "");
          }}
          className="py-1 text-xs text-accent disabled:text-muted disabled:opacity-60"
        >
          未設定にする
        </button>
      </div>
      <div className="grid grid-cols-[3fr_2fr] gap-2">
        <input type="date" aria-label={`${label}の日付`} className={input} value={date} onChange={(e) => onEdit(dateKey, e.target.value)} />
        <input type="time" aria-label={`${label}の時刻`} className={cn(input, "disabled:opacity-40")} disabled={date === ""} value={date === "" ? "" : time} onChange={(e) => onEdit(timeKey, e.target.value)} />
      </div>
    </div>
  );
}

export function FlowSheet({ mailId, card, attachable, attach, onToggleAttach, onAppendTracking, onCreateTrackingTask, recommended, outcome, match, onChangeLink, calendars, linked = null, sameDay = null, running, onEdit, onPatchNote, onRun, onOpenSubscription, onClose }: Props) {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (card && !dialog.open) dialog.showModal();
    if (!card && dialog.open) dialog.close();
  }, [card]);

  /** 紐づけ済みでも、別の予定として登録する（突き合わせが外れたときの逃げ道。閉じたら戻す） */
  const [createAnyway, setCreateAnyway] = useState(false);
  const alreadyLinked = card?.kind === "event" && !createAnyway ? linked : null;

  const f = (card?.fields ?? {}) as Record<string, string | number | null>;
  // 保存先の候補があるときは選ぶまで登録しない。省くとDaySpanの既定の保存先（使っていないカレンダー）に入る（#1632）
  const calendarChoices = calendars ?? [];
  const needsCalendar = card?.kind === "event" && calendarChoices.length > 0 && !f.calendarId;
  const meta = card ? KIND_META[card.kind] : null;
  const title =
    card?.kind === "link"
      ? `既存の${LINK_KIND_META[card.fields.kind].label}に紐づける`
      : card?.kind === "note"
        ? `${LINK_KIND_META[card.fields.kind].label}のメモに残す`
        : meta?.title;
  const app = card ? FLOW_APP_LINKS[card.kind] : null;
  // Asset Managerに同じ項目があるとき（#884）は登録内容を出し、読み取った値の入力欄は参考へ畳む
  // 家計簿の提案も、定期払いに登録があれば登録内容を出す（#896。取り込みのボタン・読み取った値はそのまま）
  const found = (card?.kind === "subscription" || card?.kind === "payment") && match?.status === "matched" ? match.matches : null;
  const byAmount = match?.status === "matched" && match.by === "amount";

  return (
    <dialog
      ref={ref}
      aria-label={title ?? "提案"}
      onClose={() => {
        setCreateAnyway(false);
        onClose();
      }}
      // 背景（::backdrop）を押したら閉じる。中身の上の操作はdialog自身が対象にならない
      onClick={(e) => e.target === e.currentTarget && ref.current?.close()}
      className="flow-sheet fixed inset-x-0 bottom-[var(--keyboard-inset)] top-auto m-0 mx-auto max-h-[min(85dvh,calc(var(--app-height)-1rem))] w-full max-w-[560px] overflow-y-auto rounded-t-[18px] border border-border bg-surface p-0 text-foreground backdrop:bg-black/55"
    >
      {card && meta && app && (
        <div className="flex flex-col gap-3 px-4 pb-[calc(1.25rem+var(--app-bottom-inset))] pt-2">
          <div aria-hidden className="mx-auto h-[5px] w-10 rounded-full bg-border" />
          <div className="flex items-center justify-between gap-2">
            <h2 className="flex flex-wrap items-center gap-2 text-[0.9375rem] font-bold">
              {meta.icon} {title}
              {recommended && <span className="rounded-full bg-accent px-2 py-0.5 text-[0.6875rem] font-bold text-accent-foreground">おすすめ</span>}
            </h2>
            <button type="button" onClick={() => ref.current?.close()} aria-label="閉じる" className="rounded-md px-2 py-1 text-lg leading-none text-muted hover:bg-rail-active">
              ✕
            </button>
          </div>
          <p className="text-[0.6875rem] leading-relaxed text-muted">
            {found && byAmount
              ? `金額（${found[0].amount?.toLocaleString("ja-JP") ?? ""}円）が一致する定期払いがAsset Managerに1件あります。名前は一致していないので、同じものか確かめてください。${card.kind === "payment" ? "今回の請求を記録したという意味ではありません。" : ""}`
              : found && card.kind === "payment"
              ? "Asset Managerの定期払いの一覧に、この支払いに合う登録があります。今回の請求を記録したという意味ではありません。家計簿への取り込みは下のボタンから行えます。"
              : found
              ? "Asset Managerの定期払いの一覧に同じ項目が見つかったので、そちらの登録内容を表示しています（読み取った値より優先）。"
              : card.kind === "payment"
              ? "AIが本文から読み取った値です。Asset Managerの画面で直してから確定してください。"
              : card.kind === "link"
              ? `AIが、すでにある${LINK_KIND_META[card.fields.kind].label}とこのメールの関連を見つけました。外れることがあるので、確かめてから紐づけてください。`
              : card.kind === "reschedule"
              ? "AIが、本文の到着予定日とタスクの日付のずれを見つけました。外れることがあるので、確かめてから変更してください。"
              : `AIが本文から読み取った値です。外れることがあるので、確かめてから${card.kind === "subscription" || card.kind === "tracking" ? "開いてください" : card.kind === "note" ? "保存してください" : "登録してください"}。`}
            {card.reason && <>　理由: {card.reason}</>}
          </p>

          {found && <RegisteredPanel key={found.map((r) => r.id).join(",")} card={card} matches={found} manual={match?.status === "matched" && match.by === "manual"} />}
          {match?.status === "unlinked" && (card.kind === "payment" || card.kind === "subscription") && (
            <p className="rounded-[10px] border border-dashed border-border bg-background px-3 py-2.5 text-xs text-muted">定期払いには紐づけていません。</p>
          )}
          {onChangeLink && (card.kind === "payment" || card.kind === "subscription") && match && match.status !== "error" && (
            <LinkControl key={`${card.kind}:${match.status}`} match={match} onChangeLink={onChangeLink} />
          )}

          {found && card.kind === "payment" && <p className="-mb-1.5 text-xs font-bold text-muted">メールから読み取った値</p>}
          {card.kind === "payment" && <PaymentSummary fields={card.fields} />}
          {card.kind === "link" && (
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 rounded-[10px] border border-border px-3 py-2.5 text-[0.8125rem]">
              <dt className="text-xs text-muted">種類</dt>
              <dd>
                {LINK_KIND_META[card.fields.kind].icon} {LINK_KIND_META[card.fields.kind].label}
              </dd>
              <dt className="text-xs text-muted">題名</dt>
              <dd className="min-w-0 break-words font-semibold">{card.fields.title}</dd>
              <dt className="text-xs text-muted">{card.fields.kind === "task" ? "期限・予定日" : "日付"}</dt>
              <dd>{card.fields.dateText ? card.fields.dateText.replaceAll("-", "/") : "なし"}</dd>
            </dl>
          )}
          {card.kind === "reschedule" && (
            <div className="flex flex-col gap-2.5">
              <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 rounded-[10px] border border-border px-3 py-2.5 text-[0.8125rem]">
                <dt className="text-xs text-muted">タスク</dt>
                <dd className="min-w-0 break-words font-semibold">{card.fields.title}</dd>
                <dt className="text-xs text-muted">今の{TASK_DATE_LABELS[card.fields.field]}</dt>
                <dd>{card.fields.from ? card.fields.from.replaceAll("-", "/") : "なし"}</dd>
              </dl>
              <Field label={`新しい${TASK_DATE_LABELS[card.fields.field]}`}>
                <input type="date" className={input} disabled={outcome?.done === true} value={String(f.date ?? "")} onChange={(e) => onEdit("reschedule", "date", e.target.value)} />
              </Field>
            </div>
          )}
          {card.kind === "subscription" && match?.status === "error" && <p className="text-[0.6875rem] text-muted">Asset Managerとの照合はできませんでした（定期払いに登録があるかは未確認）。</p>}

          <div className={cn("grid grid-cols-2 gap-2.5", (card.kind === "payment" || card.kind === "link" || card.kind === "note" || card.kind === "reschedule" || found || alreadyLinked) && "hidden")}>
            {card.kind === "subscription" && (
              <>
                <Field label="名称" className="col-span-2">
                  <input className={input} value={String(f.name ?? "")} onChange={(e) => onEdit("subscription", "name", e.target.value)} />
                </Field>
                <Field label="金額">
                  <input inputMode="decimal" className={input} value={f.amount ?? ""} onChange={(e) => onEdit("subscription", "amount", e.target.value)} />
                </Field>
                <Field label="通貨">
                  <select className={input} value={String(f.currency)} onChange={(e) => onEdit("subscription", "currency", e.target.value)}>
                    <option value="JPY">円</option>
                    <option value="USD">ドル</option>
                  </select>
                </Field>
                <Field label="周期">
                  <select className={input} value={String(f.cycle)} onChange={(e) => onEdit("subscription", "cycle", e.target.value)}>
                    <option value="MONTHLY">毎月</option>
                    <option value="YEARLY">毎年</option>
                  </select>
                </Field>
                <Field label="請求日">
                  <input inputMode="numeric" className={input} value={f.day ?? ""} onChange={(e) => onEdit("subscription", "day", e.target.value)} />
                </Field>
                <Field label="開始日" className="col-span-2">
                  <input type="date" className={input} value={String(f.startDate ?? "")} onChange={(e) => onEdit("subscription", "startDate", e.target.value)} />
                </Field>
              </>
            )}
            {card.kind === "tracking" && (
              <>
                <Field label="配送会社" className="col-span-2">
                  <select className={input} value={String(f.carrier ?? "")} onChange={(e) => onEdit("tracking", "carrier", e.target.value)}>
                    <option value="">選んでください</option>
                    {CARRIERS.map((c) => (
                      <option key={c} value={c}>
                        {CARRIER_LABELS[c]}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="追跡番号" className="col-span-2">
                  <input inputMode="text" autoCapitalize="characters" className={input} value={String(f.number ?? "")} onChange={(e) => onEdit("tracking", "number", e.target.value)} />
                </Field>
              </>
            )}
            {card.kind === "task" && (
              <>
                <Field label="タイトル" className="col-span-2">
                  <input className={input} value={String(f.title ?? "")} onChange={(e) => onEdit("task", "title", e.target.value)} />
                </Field>
                <OptionalDateTime label="期限" dateKey="due" timeKey="dueTime" fields={f} onEdit={(key, value) => onEdit("task", key, value)} />
                <OptionalDateTime label="予定日" dateKey="planned" timeKey="plannedTime" fields={f} onEdit={(key, value) => onEdit("task", key, value)} />
                <p className="col-span-2 -mt-1 text-[0.6875rem] text-muted">期限・予定日はどちらも空のままで作れます。時刻は日付を選ぶと入力できます。</p>
                <Field label="メモ" className="col-span-2">
                  <textarea rows={2} className={textarea} value={String(f.memo ?? "")} onChange={(e) => onEdit("task", "memo", e.target.value)} />
                </Field>
                {attachable && (
                  <label className="col-span-2 flex items-start gap-2 text-xs">
                    <input type="checkbox" checked={attach} disabled={outcome?.done === true} onChange={(e) => onToggleAttach(e.target.checked)} className="mt-0.5 size-4 accent-accent" />
                    <span className="min-w-0 break-words">
                      追跡番号もメモに入れる
                      <span className="block text-[0.6875rem] text-muted">
                        {attachable.carrier ? `${CARRIER_LABELS[attachable.carrier]} ` : ""}
                        {attachable.number}
                      </span>
                    </span>
                  </label>
                )}
              </>
            )}
            {card.kind === "event" && (
              <>
                <Field label="タイトル" className="col-span-2">
                  <input className={input} value={String(f.title ?? "")} onChange={(e) => onEdit("event", "title", e.target.value)} />
                </Field>
                <Field label="開始日">
                  <input type="date" className={input} value={String(f.date ?? "")} onChange={(e) => onEdit("event", "date", e.target.value)} />
                </Field>
                <Field label="開始時刻">
                  <input type="time" className={input} value={String(f.startTime ?? "")} onChange={(e) => onEdit("event", "startTime", e.target.value)} />
                </Field>
                <Field label="終了日（日をまたぐときだけ）">
                  <input type="date" className={input} value={String(f.endDate ?? "")} min={String(f.date ?? "") || undefined} onChange={(e) => onEdit("event", "endDate", e.target.value)} />
                </Field>
                <Field label="終了時刻">
                  <input type="time" className={input} value={String(f.endTime ?? "")} onChange={(e) => onEdit("event", "endTime", e.target.value)} />
                </Field>
                <Field label="場所（任意）" className="col-span-2">
                  <input className={input} maxLength={100} value={String(f.location ?? "")} onChange={(e) => onEdit("event", "location", e.target.value)} />
                </Field>
                <Field label="保存先カレンダー" className="col-span-2">
                  <select className={input} value={String(f.calendarId ?? "")} onChange={(e) => onEdit("event", "calendarId", e.target.value)}>
                    {/* 候補が取れたときは既定の保存先を選ばせない（#1632）。取れなかった・取得中だけ既定で登録できる */}
                    <option value="" disabled={calendarChoices.length > 0}>
                      {calendarChoices.length > 0 ? "選んでください" : calendars === null ? "既定の保存先（DaySpan。候補を読み込み中）" : "既定の保存先（DaySpan）"}
                    </option>
                    {f.calendarId && !calendarChoices.some((c) => c.id === f.calendarId) && <option value={String(f.calendarId)}>{calendars === null ? "読み込み中…" : "（候補に無いカレンダー）"}</option>}
                    {calendarChoices.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                  {needsCalendar && <p className="mt-1 text-[0.6875rem] text-danger">保存先のカレンダーを選んでください。</p>}
                </Field>
                <Field label="メモ" className="col-span-2">
                  <textarea rows={2} className={textarea} value={String(f.memo ?? "")} onChange={(e) => onEdit("event", "memo", e.target.value)} />
                </Field>
              </>
            )}
          </div>

          {!linked && sameDay && (
            <p className="rounded-[10px] border border-dashed border-border bg-background px-3 py-2.5 text-xs text-muted">
              このメールは同じ日の{LINK_KIND_META[sameDay.kind].label}に紐づけ済みです。同じ用件なら登録は要りません。
              <b className="mt-0.5 block break-words text-foreground">{linkTargetLabel(sameDay)}</b>
            </p>
          )}

          {alreadyLinked ? (
            <>
              <p className="rounded-[10px] border border-fair/40 bg-fair-surface px-3 py-2.5 text-[0.8125rem]">
                このメールは次の{LINK_KIND_META[alreadyLinked.kind].label}に紐づけ済みです。
                <b className="mt-0.5 block break-words">{linkTargetLabel(alreadyLinked)}</b>
              </p>
              <a href={linkAppUrl(alreadyLinked.kind, alreadyLinked.dateText)} target="_blank" rel="noopener noreferrer" className="rounded-[10px] bg-accent px-3 py-2.5 text-center text-sm font-bold text-accent-foreground">
                紐づけた{LINK_KIND_META[alreadyLinked.kind].label}を開く ↗
              </a>
              <button type="button" onClick={() => setCreateAnyway(true)} className="py-1 text-center text-xs text-accent hover:underline">
                別の予定として新しく登録する
              </button>
            </>
          ) : card.kind === "payment" ? (
            <PaymentActions card={card} outcome={outcome} running={running} onRun={onRun} fallback={app} />
          ) : card.kind === "tracking" ? (
            <>
              <TrackingActions card={card} />
              <TrackingTaskSection mailId={mailId} tracking={card.fields} outcome={outcome} running={running} onAppend={onAppendTracking} onCreate={onCreateTrackingTask} />
            </>
          ) : card.kind === "note" ? (
            <NoteSection card={card} outcome={outcome} running={running} onPatch={onPatchNote} onRun={onRun} />
          ) : card.kind === "reschedule" ? (
            <>
              <button type="button" disabled={running || outcome?.done === true || !card.fields.date} onClick={() => onRun(card)} className={primary}>
                {running ? "変更しています…" : outcome?.done ? "変更済み" : meta.run}
              </button>
              {outcome?.done && (
                <a href={linkAppUrl("task", card.fields.date)} target="_blank" rel="noopener noreferrer" className="text-center text-xs text-accent hover:underline">
                  タスクを開く ↗
                </a>
              )}
              <p className="text-center text-[0.6875rem] text-muted">{TASK_DATE_LABELS[card.fields.field]}だけを書き換え、このメールをタスクに紐づけます。</p>
            </>
          ) : card.kind === "link" ? (
            <>
              <button type="button" disabled={running || outcome?.done === true} onClick={() => onRun(card)} className={primary}>
                {running ? "紐づけています…" : outcome?.done ? "紐づけ済み" : `この${LINK_KIND_META[card.fields.kind].label}に紐づける`}
              </button>
              {outcome?.done && (
                <a href={linkAppUrl(card.fields.kind, card.fields.dateText)} target="_blank" rel="noopener noreferrer" className="text-center text-xs text-accent hover:underline">
                  {linkTargetLabel(card.fields)}を開く ↗
                </a>
              )}
              <p className="text-center text-[0.6875rem] text-muted">紐づけはMorrowの控えです。予定・タスクそのものは変わりません。あとから「このメールに紐づけた予定・タスク」で解除できます。</p>
            </>
          ) : card.kind === "subscription" && found ? (
            <>
              <details className="text-xs text-muted">
                <summary className="cursor-pointer">メールから読み取った値（参考）</summary>
                {String(f.name ?? "")}・{f.amount !== null && f.amount !== undefined ? `${f.amount}${f.currency === "USD" ? "ドル" : "円"}` : "金額は読み取れず"}・{f.cycle === "YEARLY" ? "毎年" : "毎月"}
              </details>
              <a href={ASSET_MANAGER_SUBSCRIPTIONS_URL} target="_blank" rel="noopener noreferrer" className="rounded-[10px] bg-accent px-3 py-2.5 text-center text-sm font-bold text-accent-foreground">
                Asset Managerで開く ↗
              </a>
              <p className="text-[0.6875rem] text-muted">表示は読み取り専用です。メールの内容と違うときは、Asset Manager側で直してください（iPhoneのMorrowアプリではAsset Managerアプリで開きます）。</p>
            </>
          ) : card.kind === "subscription" ? (
            <>
              <a
                href={subscriptionLink(card.fields)}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => onOpenSubscription(card)}
                className="rounded-[10px] bg-accent px-3 py-2.5 text-center text-sm font-bold text-accent-foreground"
              >
                {meta.run}
              </a>
              <p className="text-[0.6875rem] text-muted">入力欄の内容は引き継がれません。Asset Managerのサブスク画面が開くだけなので（iPhoneのMorrowアプリではAsset Managerアプリで開きます）、登録はAsset Manager側で行ってください。</p>
            </>
          ) : card.kind === "task" && outcome?.done ? (
            <>
              {/* 作成後は「実行済み」ではなくタスクを開く（#1022）。iPhoneの殻はYoteiFlowアプリへ渡す */}
              <a href={taskOpenUrl(card.fields)} target="_blank" rel="noopener noreferrer" className="rounded-[10px] bg-accent px-3 py-2.5 text-center text-sm font-bold text-accent-foreground">
                タスクを開く ↗
              </a>
              <p className="text-center text-[0.6875rem] text-muted">
                {taskOpensInApp(card.fields)
                  ? "タスクの日のカレンダーが開きます（iPhoneのMorrowアプリでは予定フローのアプリで開きます）。"
                  : "日付が無いので、ブラウザでDaySpanのタスク一覧が開きます（アプリでは開きません）。"}
              </p>
            </>
          ) : (
            <>
              <button
                type="button"
                disabled={running || outcome?.done === true || needsCalendar}
                onClick={() => onRun(card)}
                className="rounded-[10px] bg-accent px-3 py-2.5 text-sm font-bold text-accent-foreground transition-opacity disabled:opacity-50"
              >
                {running ? "実行しています…" : outcome?.done ? "実行済み" : meta.run}
              </button>
              <a href={app.url} target="_blank" rel="noopener noreferrer" className="text-center text-xs text-accent hover:underline">
                {app.label} ↗
              </a>
              <p className="text-center text-[0.6875rem] text-muted">開いても入力値は引き継がれません。</p>
            </>
          )}

          {outcome && (
            <p role={outcome.error ? "alert" : "status"} className={cn("text-xs", outcome.error ? "text-danger" : "text-muted")}>
              {outcome.text}
            </p>
          )}
        </div>
      )}
    </dialog>
  );
}

/** Asset Managerで見つかった定期払いの登録（読み取り専用。#884）。候補が複数なら選ぶ。 */
function RegisteredPanel({ card, matches, manual = false }: { card: Suggestion; matches: RegisteredSubscription[]; manual?: boolean }) {
  const [picked, setPicked] = useState(0);
  const current = matches[picked] ?? matches[0];
  const invoice = differingInvoiceAmount(card, current);
  return (
    <div className="flex flex-col gap-2 rounded-[10px] border border-fair/40 bg-fair-surface px-3 py-2.5 text-[0.8125rem]">
      {matches.length > 1 && (
        <div role="radiogroup" aria-label="候補" className="flex flex-col gap-1">
          {matches.map((r, index) => (
            <button key={r.id} type="button" role="radio" aria-checked={index === picked} onClick={() => setPicked(index)} className={cn("rounded-lg border px-2 py-1 text-left text-xs", index === picked ? "border-accent bg-background font-bold" : "border-border")}>
              {registeredSummary(r)}
            </button>
          ))}
        </div>
      )}
      <p className="flex flex-wrap items-center gap-2 text-base font-bold">
        {current.name}
        {manual && <span className="rounded-full bg-background px-2 py-0.5 text-[0.6875rem] font-bold text-accent">手動で設定</span>}
        {current.statusLabel && <span className="rounded-full bg-background px-2 py-0.5 text-[0.6875rem] font-bold text-fair">{current.statusLabel}</span>}
      </p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
        {registeredDetails(current).map((row) => (
          <div key={row.label} className="contents">
            <dt className="text-xs text-muted">{row.label}</dt>
            <dd className="min-w-0 break-words font-semibold">{row.value}</dd>
          </div>
        ))}
      </dl>
      {invoice && <p className="rounded-lg bg-amber-500/10 px-2.5 py-1.5 text-xs font-bold text-amber-800 dark:text-amber-300">今回の請求は{invoice}で、登録額と違います。</p>}
    </div>
  );
}

/**
 * 定期払いの紐づけを変える・外す（#1130）。押すとAsset Managerの登録済みの一覧を取り、選ばせる。
 * 保存するのはMorrow上の表示の控えだけで、Asset Managerの登録は変わらない。
 */
function LinkControl({ match, onChangeLink }: { match: SubscriptionMatch; onChangeLink: (subscriptionId: number | null | "auto") => Promise<string | null> }) {
  const [list, setList] = useState<RegisteredSubscription[] | null | "loading">(null);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const currentId = match.status === "matched" ? match.matches[0].id : null;

  async function openPicker() {
    setOpen(true);
    setError(null);
    setList("loading");
    try {
      const response = await fetch("/api/mail/flow/subscription-link");
      const data = response.ok ? ((await response.json()) as { subscriptions?: RegisteredSubscription[] }) : null;
      if (data?.subscriptions) setList(data.subscriptions);
      else {
        setList(null);
        setError("Asset Managerの定期払いの一覧を取得できませんでした。");
      }
    } catch {
      setList(null);
      setError("通信できませんでした。");
    }
  }

  async function choose(value: number | null | "auto") {
    setSaving(true);
    setError(null);
    const message = await onChangeLink(value);
    setSaving(false);
    if (message) setError(message);
    else setOpen(false);
  }

  const optionClass = (on: boolean) => cn("rounded-lg border px-2 py-1.5 text-left text-xs disabled:opacity-50", on ? "border-accent bg-background font-bold" : "border-border");
  return (
    <div className="flex flex-col gap-1.5 text-xs">
      {!open ? (
        <button type="button" onClick={() => void openPicker()} className="self-start font-bold text-accent hover:underline">
          {match.status === "matched" ? "違う定期払いにする／紐づけを外す" : "定期払いを選んで紐づける"}
        </button>
      ) : (
        <div className="flex flex-col gap-1.5 rounded-[10px] border border-border px-3 py-2.5" role="radiogroup" aria-label="紐づける定期払い">
          <p className="text-muted">紐づける定期払いを選んでください（Asset Managerに登録済みのもの）</p>
          {list === "loading" && <p className="text-muted">一覧を取得しています…</p>}
          {Array.isArray(list) && list.length === 0 && <p className="text-muted">登録済みの定期払いがありません。</p>}
          {Array.isArray(list) &&
            list.map((r) => (
              <button key={r.id} type="button" role="radio" aria-checked={r.id === currentId} disabled={saving} onClick={() => void choose(r.id)} className={optionClass(r.id === currentId)}>
                {r.id === currentId && "✓ "}
                {registeredSummary(r)}
              </button>
            ))}
          <button type="button" role="radio" aria-checked={match.status === "unlinked"} disabled={saving} onClick={() => void choose(null)} className={cn(optionClass(match.status === "unlinked"), "border-dashed text-muted")}>
            どの定期払いにも紐づけない
          </button>
          <div className="flex items-center justify-between gap-2">
            <button type="button" disabled={saving} onClick={() => void choose("auto")} className="text-muted hover:underline disabled:opacity-50">
              自動の判定に戻す
            </button>
            <button type="button" disabled={saving} onClick={() => setOpen(false)} className="text-muted hover:underline disabled:opacity-50">
              閉じる
            </button>
          </div>
          <p className="text-[0.6875rem] text-muted">Morrowの表示だけを直します。Asset Managerの登録は変わりません。</p>
        </div>
      )}
      {error && <p className="text-danger">{error}</p>}
    </div>
  );
}

/** 発送状況の追跡（#972）。番号入りの配送会社のページを新しいタブで開く。検証を通らなければ開けず、理由を出す。 */
function TrackingActions({ card }: { card: Extract<Suggestion, { kind: "tracking" }> }) {
  const { carrier, number } = card.fields;
  const blocker = trackingBlocker(carrier, number);
  const url = trackingUrl(carrier, number);
  const [copied, setCopied] = useState(false);
  return (
    <>
      {blocker && <p className="text-[0.6875rem] text-danger">{blocker}</p>}
      {url ? (
        <a href={url} target="_blank" rel="noopener noreferrer" className={primary}>
          {carrier ? CARRIER_LABELS[carrier] : ""}の追跡ページを開く ↗
        </a>
      ) : (
        <span aria-disabled="true" className={cn(primary, "opacity-45")}>
          {KIND_META.tracking.run}
        </span>
      )}
      {number && (
        <button
          type="button"
          className="text-center text-xs text-accent hover:underline"
          onClick={() => {
            void navigator.clipboard?.writeText(number).then(() => setCopied(true)).catch(() => {});
          }}
        >
          {copied ? "番号をコピーしました" : "追跡番号をコピー"}
        </button>
      )}
      <p className="text-center text-[0.6875rem] text-muted">番号を入れた状態で配送会社のサイトが開きます（iPhoneのMorrowアプリでは外部のブラウザで開きます）。</p>
    </>
  );
}

const primary = "rounded-[10px] bg-accent px-3 py-2.5 text-center text-sm font-bold text-accent-foreground transition-opacity disabled:opacity-50";

/** 家計簿の主ボタン（#781）。確認待ちのレシートを作り、Asset Managerのレシート編集画面を開く。作れないときは理由と逃げ道のリンク。 */
function PaymentActions({
  card,
  outcome,
  running,
  onRun,
  fallback,
}: {
  card: Extract<Suggestion, { kind: "payment" }>;
  outcome: CardResult | undefined;
  running: boolean;
  onRun: (card: Suggestion) => void;
  fallback: { label: string; url: string };
}) {
  const blocker = paymentBlocker(card.fields);
  if (blocker) {
    return (
      <>
        <p className="text-[0.6875rem] text-danger">{blocker}</p>
        <a href={fallback.url} target="_blank" rel="noopener noreferrer" className={primary}>
          {fallback.label} ↗
        </a>
      </>
    );
  }
  return (
    <>
      {outcome?.href ? (
        // 作った後は同じレシートを開き直すリンクにする（自動で開けなかった環境の逃げ道も兼ねる）
        <a href={outcome.href} target="_blank" rel="noopener noreferrer" className={primary}>
          Asset Managerでレシートを開く ↗
        </a>
      ) : (
        <button type="button" disabled={running} onClick={() => onRun(card)} className={primary}>
          {running ? "レシートを作っています…" : KIND_META.payment.run}
        </button>
      )}
      <p className="text-center text-[0.6875rem] text-muted">
        確認待ちのレシートとして作り、Asset Managerで開きます（iPhoneのMorrowアプリではAsset Managerアプリで開きます）。カテゴリ・メモ・品目の修正と確定はAsset Managerで行います。
      </p>
    </>
  );
}
