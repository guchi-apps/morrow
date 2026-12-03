"use client";

import { useEffect, useState } from "react";

import { normalizeNumberInput, type SelectOption } from "@/lib/hermes/field-input-core";
import { WEEKDAYS } from "@/lib/scheduled-push-rule";

/**
 * 確認カード・質問カードの入力部品（#1326）。日付は端末標準のカレンダー、数値は数字キーボード、
 * 選ぶ項目は端末標準の `<select>`。**文字は16px**（iOSが入力時に拡大しないように）。
 */

const OTHER = "__other__";

export function boxClass(warn?: boolean): string {
  return `min-h-10 w-full min-w-0 rounded-md border px-2 py-1.5 text-base disabled:opacity-45 ${warn ? "border-amber-500 bg-amber-50 dark:bg-amber-950" : "border-border bg-background"}`;
}

type Common = { label: string; value: string; onChange: (next: string) => void; disabled?: boolean; warn?: boolean };

export function DateInput({ label, value, onChange, disabled, warn }: Common) {
  return (
    <div className="relative w-full min-w-0">
      <input
        type="date"
        aria-label={label}
        value={value}
        disabled={disabled}
        // iOSは空の日付欄が潰れるので高さを保つ。空の間は標準の表示を消して「日付を選ぶ」を重ねる
        className={`peer block appearance-none ${boxClass(warn)} ${value ? "" : "text-transparent focus:text-foreground"}`}
        onChange={(event) => onChange(event.target.value)}
        onClick={(event) => {
          // PCのブラウザは右端のアイコン以外を押してもカレンダーが開かないため
          try {
            event.currentTarget.showPicker?.();
          } catch {
            // 開けない環境では標準の入力のまま
          }
        }}
      />
      {!value && <span className="pointer-events-none absolute inset-y-0 left-2 flex items-center text-base text-muted peer-focus:hidden">日付を選ぶ</span>}
    </div>
  );
}

export function NumberInput({ label, value, onChange, disabled, warn, decimal, yen, placeholder }: Common & { decimal: boolean; yen: boolean; placeholder?: string }) {
  return (
    <div className="flex w-full min-w-0 items-center gap-1.5">
      {yen && <span aria-hidden="true" className="text-muted">¥</span>}
      <input
        type="text"
        inputMode={decimal ? "decimal" : "numeric"}
        aria-label={label}
        value={value}
        disabled={disabled}
        placeholder={placeholder}
        className={`${boxClass(warn)} text-right tabular-nums`}
        onChange={(event) => onChange(event.target.value)}
        // 変換の途中で書き換えると文字が重なるので、整えるのは欄を離れたとき
        onBlur={() => onChange(normalizeNumberInput(value))}
      />
    </div>
  );
}

/** 曜日の切り替え（#1363）。値は日→土の順の文字列（「月金」）。 */
export function WeekdayInput({ label, value, onChange, disabled, warn }: Common) {
  return (
    <div role="group" aria-label={label} className={`grid grid-cols-[repeat(7,minmax(0,2.5rem))] gap-1 rounded-md ${warn ? "bg-amber-50 p-1 dark:bg-amber-950" : ""}`}>
      {WEEKDAYS.map((day) => {
        const on = value.includes(day);
        return (
          <button
            key={day}
            type="button"
            aria-pressed={on}
            disabled={disabled}
            onClick={() => onChange(WEEKDAYS.filter((d) => (d === day ? !on : value.includes(d))).join(""))}
            className={`min-h-10 rounded-md border text-sm disabled:opacity-45 ${on ? "border-accent bg-accent text-accent-foreground" : "border-border bg-background"}`}
          >
            {day}
          </button>
        );
      })}
    </div>
  );
}

type ChoiceProps = Common & {
  options: readonly SelectOption[];
  /** 空を選べるときの言い方。nullなら必須（「選んでください」は選び直せない）。 */
  emptyLabel: string | null;
  /** 一覧に無い値を手で入力できる。 */
  allowOther: boolean;
  loading?: boolean;
  otherPlaceholder?: string;
  /** 必須の欄で、まだ選んでいないときの言い方。 */
  promptText?: string;
};

export function ChoiceSelect({ label, value, onChange, disabled, warn, options, emptyLabel, allowOther, loading, otherPlaceholder, promptText = "選んでください" }: ChoiceProps) {
  const [typing, setTyping] = useState(false);
  const listed = options.some((o) => o.value === value);
  // 一覧に無い値（Hermesの提案など）は、消さずに手入力の欄へ出す
  const other = allowOther && !loading && (typing || (value !== "" && !listed));

  return (
    <div className="flex w-full min-w-0 flex-col gap-1.5">
      <select
        aria-label={label}
        className={boxClass(warn)}
        disabled={disabled || loading}
        value={loading ? "" : other ? OTHER : value}
        onChange={(event) => {
          const picked = event.target.value;
          setTyping(picked === OTHER);
          onChange(picked === OTHER ? "" : picked);
        }}
      >
        <option value="" disabled={emptyLabel === null}>
          {loading ? value || "一覧を読み込み中…" : (emptyLabel ?? promptText)}
        </option>
        {!loading &&
          options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        {!loading && allowOther && <option value={OTHER}>その他（入力する）</option>}
      </select>
      {other && (
        <input
          aria-label={`${label}の入力`}
          className={boxClass(warn)}
          value={value}
          disabled={disabled}
          maxLength={100}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          placeholder={otherPlaceholder}
          onChange={(event) => {
            setTyping(true);
            onChange(event.target.value);
          }}
        />
      )}
    </div>
  );
}

type List = { state: "loading" } | { state: "ok"; items: string[] } | { state: "failed"; reason: string };

/** サーバーから取る一覧。応答の `field` が文字列の配列なら一覧、そうでなければ `error` を理由にする。 */
function useRemoteList(url: string, field: string): List {
  const [list, setList] = useState<List>({ state: "loading" });
  useEffect(() => {
    let alive = true;
    void (async () => {
      let next: List;
      try {
        const response = await fetch(url);
        const data = (await response.json().catch(() => null)) as Record<string, unknown> | null;
        const items = data?.[field];
        next =
          response.ok && Array.isArray(items)
            ? { state: "ok", items: items as string[] }
            : { state: "failed", reason: typeof data?.error === "string" ? data.error : "取得できませんでした" };
      } catch {
        next = { state: "failed", reason: "通信できませんでした" };
      }
      if (alive) setList(next);
    })();
    return () => {
      alive = false;
    };
  }, [url, field]);
  return list;
}

/** サーバーの一覧から選ぶ欄。取れないときは理由を添えて文字入力にする（操作そのものは止めない）。 */
export function RemoteSelect({ url, field, placeholder, inputPlaceholder, ...common }: Common & { url: string; field: string; placeholder: string; inputPlaceholder: string }) {
  const list = useRemoteList(url, field);

  if (list.state === "failed") {
    return (
      <div className="flex w-full min-w-0 flex-col gap-1">
        <input
          aria-label={common.label}
          className={boxClass(common.warn)}
          value={common.value}
          disabled={common.disabled}
          maxLength={100}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          placeholder={inputPlaceholder}
          onChange={(event) => common.onChange(event.target.value)}
        />
        <p className="text-xs text-red-700 dark:text-red-400">一覧を取得できませんでした（{list.reason.replace(/。$/, "")}）。名前を入力してください。</p>
      </div>
    );
  }

  return (
    <ChoiceSelect
      {...common}
      options={list.state === "ok" ? list.items.map((item) => ({ value: item, label: item })) : []}
      emptyLabel={null}
      allowOther
      loading={list.state === "loading"}
      otherPlaceholder={inputPlaceholder}
      promptText={placeholder}
    />
  );
}
