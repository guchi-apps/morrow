import { TIME_OPTIONS } from "./schedule-core.ts";

/**
 * 確認カード・質問カードで、項目に合わせた入力部品を選ぶための部分（#1326）。DB・ネットワークに触れない。
 * クライアントからもimportする。`test/hermes-field-input.test.ts` が固定する。
 * 値の検証の正はサーバー側（`proposal-core.ts`）で、ここは入力の形を整えるだけ。
 */

/** 全角の数字・小数点を半角にし、桁区切り・通貨の記号・空白を落とす。数字でない残りは消さない（サーバーが断る）。 */
export function normalizeNumberInput(raw: string): string {
  return raw
    .replace(/[０-９．]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/[,，、\s¥￥円]/g, "");
}

export type FieldControl =
  | { type: "date" }
  | { type: "number"; decimal: boolean; yen: boolean }
  | { type: "select"; options: SelectOption[]; emptyLabel: string | null; allowOther: boolean; boolean: boolean }
  | { type: "paymentMethod" }
  | { type: "weekdays" }
  | { type: "text" };

export type SelectOption = { value: string; label: string };

const OPTION_LABELS: Record<string, string> = {
  JPY: "円",
  USD: "ドル",
  MONTHLY: "毎月",
  YEARLY: "毎年",
  SUBSCRIPTION: "サブスク",
  INSURANCE: "保険",
  TAX: "税金",
  INSTALLMENT: "分割払い",
  OTHER_FIXED_COST: "その他の固定費",
  considering: "解約を検討中",
  procedure_completed: "手続きが完了",
};

export function optionLabel(value: string): string {
  return OPTION_LABELS[value] ?? value;
}

export const CURRENCY_OPTIONS: SelectOption[] = [
  ["USD", "米ドル"],
  ["EUR", "ユーロ"],
  ["GBP", "英ポンド"],
  ["KRW", "韓国ウォン"],
  ["CNY", "中国元"],
  ["TWD", "台湾ドル"],
  ["HKD", "香港ドル"],
  ["SGD", "シンガポールドル"],
  ["THB", "タイバーツ"],
  ["AUD", "豪ドル"],
  ["CAD", "カナダドル"],
  ["CHF", "スイスフラン"],
].map(([value, name]) => ({ value: value!, label: `${name}（${value}）` }));

const range = (from: number, to: number, suffix: string): SelectOption[] =>
  Array.from({ length: to - from + 1 }, (_, i) => ({ value: String(from + i), label: `${from + i}${suffix}` }));

type ControlField = { key: string; kind: string; required: boolean; options: readonly string[] | null };

/** 項目の種類から入力部品を決める。`tool` は空の選択肢の言い方（変更しない／指定なし）にだけ使う。 */
export function controlFor(field: ControlField, tool: string): FieldControl {
  const emptyLabel = field.required ? null : tool === "update_subscription" ? "変更しない" : "指定なし";
  const select = (options: SelectOption[], extra: { allowOther?: boolean; boolean?: boolean; emptyLabel?: string | null } = {}): FieldControl => ({
    type: "select",
    options,
    emptyLabel: extra.emptyLabel !== undefined ? extra.emptyLabel : emptyLabel,
    allowOther: extra.allowOther ?? false,
    boolean: extra.boolean ?? false,
  });

  if (field.kind === "date") return { type: "date" };
  if (field.kind === "weekdays") return { type: "weekdays" };
  if (field.kind === "time") return select(TIME_OPTIONS.map((value) => ({ value, label: value })));
  if (field.kind === "bool") return select([{ value: "true", label: "はい" }, { value: "false", label: "いいえ" }], { boolean: true });
  if (field.kind === "enum") return select((field.options ?? []).map((value) => ({ value, label: optionLabel(value) })));
  if (field.key === "originalCurrency") return select(CURRENCY_OPTIONS, { allowOther: true, emptyLabel: "なし（円払い）" });
  if (field.key === "billingDay") return select(range(1, 31, "日"));
  if (field.key === "billingMonth") return select(range(1, 12, "月"), { emptyLabel: "指定なし" });
  if (field.key === "paymentMethodName") return { type: "paymentMethod" };
  if (field.kind === "int") return { type: "number", decimal: false, yen: false };
  // 家計簿の金額は円の整数。サブスクの請求額はドルもあるので小数を打てるようにする
  if (field.kind === "number") {
    const yen = field.key === "amount" && tool === "import_payment";
    return { type: "number", decimal: !yen, yen };
  }
  return { type: "text" };
}

/** 別の欄の値しだいで必須になる項目。空でも畳まない（隠れたまま「入力してください」と断られないように）。 */
const CONDITIONAL_KEYS = new Set(["billingMonth", "usableUntil", "paymentMethodEffectiveFrom"]);

/** 空の任意項目を「そのほかの項目」に畳むか。Issueの起案は内容を一通り見せるので畳まない。 */
export function isFoldedField(field: { key: string; value: unknown; editable: boolean; required: boolean; needsCheck: boolean }, tool: string): boolean {
  if (tool === "create_issue") return false;
  return field.editable && !field.required && !field.needsCheck && field.value === null && !CONDITIONAL_KEYS.has(field.key);
}

const DATE_QUESTION_RE = /日付|何月何日|(支払日|購入日|利用日|開始日|終了日|期限)(は|を)|いつ(の|です|でした|まで|から|支払|払|買|購入|にし)|何日(です|でした|に(支払|払|買))/;
const AMOUNT_QUESTION_RE = /金額|いくら|何円/;
/** 毎月の支払日・時刻・期間を聞く質問は、日付1つでは答えられない。 */
const NOT_A_DATE_RE = /毎月|毎年|何時|時刻|時間|期間/;

/**
 * Hermesの質問（`clarify`）が日付か金額を聞いているか。選択肢の無い質問だけが対象。
 * 文面からの推定なので、画面は「文章で答える」へ切り替えられる形を必ず残す。両方を聞く質問は文章のままにする。
 */
export function clarifyInputKind(question: { question: string; choices: readonly string[] | null }): "date" | "amount" | null {
  if (question.choices !== null) return null;
  const date = DATE_QUESTION_RE.test(question.question) && !NOT_A_DATE_RE.test(question.question);
  const amount = AMOUNT_QUESTION_RE.test(question.question);
  if (date === amount) return null;
  return date ? "date" : "amount";
}

/** 支払い方法の候補。登録済みの定期払いで使われている名前を、重複なく並べる。 */
export function paymentMethodNames(registered: readonly { paymentMethod: string | null }[]): string[] {
  const names = registered.map((r) => r.paymentMethod?.trim() ?? "").filter((name) => name !== "" && name.length <= 50);
  return [...new Set(names)];
}
