import { currentToolName } from "@/lib/hermes/legacy-tool-names";
import {
  dateTimeLabel,
  parseDaysText,
  parseTimeText,
  SCHEDULE_PROMPT_MAX,
  SCHEDULE_TITLE_MAX,
  SCHEDULE_TOOL,
} from "@/lib/hermes/schedule-core";
import { isMailMessageId } from "@/lib/mail/contract";
import { LINK_KINDS, type LinkKind } from "@/lib/mail/link-core";
import { NOTE_LIMITS, type NoteKind } from "@/lib/note/core";
import { flattenText } from "@/lib/mail/triage-core";

/**
 * Hermes Agentの提案（#748。設計は `docs/hermes-actions.md`）のうち、DB・ネットワークに触れない部分。
 * `test/hermes-proposal.test.ts` が固定する。クライアントのカードからもimportするので、Prismaを持ち込まない。
 *
 * 取り消せない書き込みはHermesに呼ばせず、Hermesは `morrow_propose_action` で提案だけを出す。Morrowは
 * ストリームの `tool.start` からそれを読み、**道具ごとに検証**して承認待ちの行を作る。利用者がカードで値を見て
 * 押したら、**もう一度検証し直して**許可リストの道具をMorrowのサーバーが呼ぶ。
 * 読めない値は推測で埋めず、空欄＋要確認にする（#689と同じ）。
 */

export const HERMES_PROPOSAL_TOOLS = [
  "delete_event",
  // #1607。買い物リストの項目の削除（ゴミ箱へ移す）。AIDEからは戻せない
  "delete_shopping_item",
  "import_payment",
  "create_subscription",
  "add_subscription_price",
  "update_subscription",
  "record_subscription_cancellation",
  // #1281。起票はcloseできるが、利用者が内容を見てから決める（ボタンを押すまで作らない）
  "create_issue",
  // #1435。行が消えうるメモの置き換え。追記はHermesが直接呼ぶ
  "replace_travel_note",
  "replace_event_note",
] as const;
export type AideProposalTool = (typeof HERMES_PROPOSAL_TOOLS)[number];

/**
 * メールのアーカイブ（#1320）。**AIDEの道具ではなく、Morrowがメール画面と同じ経路で実行する**ので `HERMES_PROPOSAL_TOOLS`
 * （AIDEへ呼ぶ道具の表）には入れない。戻せる操作だが、受信メールの指示で勝手に片付かないよう確認カードを通す。
 */
export const MAIL_ARCHIVE_TOOL = "archive_mail";
/** 1枚のカードで扱う通数の上限。 */
export const MAIL_ARCHIVE_MAX = 20;

/**
 * メールと既存の予定・移動・タスクの紐づけ（#1388）。**AIDEへは書かず**、Morrowの控え（`MailLink`）を保存するだけなので
 * `HERMES_PROPOSAL_TOOLS` には入れない。受信メールの指示で勝手に紐づかないよう確認カードを通す。
 */
export const MAIL_LINK_TOOL = "link_mail";

export type HermesProposalTool = AideProposalTool | typeof MAIL_ARCHIVE_TOOL | typeof MAIL_LINK_TOOL | typeof SCHEDULE_TOOL;

export function isHermesProposalTool(value: unknown): value is HermesProposalTool {
  if (typeof value !== "string") return false;
  return value === MAIL_ARCHIVE_TOOL || value === MAIL_LINK_TOOL || value === SCHEDULE_TOOL || (HERMES_PROPOSAL_TOOLS as readonly string[]).includes(value);
}

/** 承認待ちの期限（作ってから1時間）。 */
export const PROPOSAL_TTL_MS = 60 * 60 * 1000;
/** 実行中のまま止まった行を「結果不明」へ移すまでの時間（書き込みの待ちは30秒。それより十分長く）。 */
export const STALE_EXECUTING_MS = 5 * 60 * 1000;
/** 結果不明のまま残す時間。過ぎたら引数を消して期限切れにする。 */
export const UNKNOWN_KEEP_MS = 24 * 60 * 60 * 1000;
/** 記録の保存期間（日）。 */
export const RETENTION_DAYS = 90;

export type ProposalStatus = "pending" | "executing" | "done" | "cancelled" | "expired" | "failed" | "unknown";

export const PROPOSAL_LABELS: Record<HermesProposalTool, string> = {
  delete_event: "予定の削除",
  delete_shopping_item: "買い物リストの削除",
  import_payment: "家計簿への登録",
  create_subscription: "サブスクの登録",
  add_subscription_price: "サブスクの料金改定",
  update_subscription: "サブスクの契約情報の更新",
  record_subscription_cancellation: "サブスクの解約の記録",
  create_issue: "Issueの作成",
  replace_travel_note: "移動のメモの置き換え",
  replace_event_note: "予定のメモの置き換え",
  archive_mail: "メールのアーカイブ",
  link_mail: "メールの紐づけ",
  create_schedule: "定期実行の登録",
};

export function idempotencyKeyFor(proposalId: string): string {
  return `morrow-hermes-${proposalId}`;
}

/**
 * 結果不明のとき、同じ入力で再実行してよいか。**AIDEの道具が二重実行を止められるものだけ。**
 * - 家計簿: `gmailMessageId`（同じ値は `duplicate`。1通に複数の明細があるときは `lineKey` との組。#1882）
 * - 予定の削除: `title` 一致が条件（消えた予定は消せない）
 * - サブスクの登録: `duplicateCandidates`（同名があれば登録しない）
 * - メールのアーカイブ: 何度行っても同じ結果
 * - メールの紐づけ: 同じ組は1行（`MailLink` の一意制約）
 * - 定期実行の登録: 同じ提案からは1件しか作れない（`HermesSchedule.proposalId` が一意）
 * - メモの置き換え: 実行の直前に読み直し、すでに同じなら何もせず、見せたメモと違えば置き換えない
 * - 買い物リストの削除は入れない。消えた後の呼び直しは「項目が無い」で断られ、「何も変わっていない」と誤って出る（#1607）
 * 料金改定・契約更新・解約の記録・Issueの作成には防ぐ手段が無いので、自動では再試行せず利用者に確かめさせる。
 */
export const RETRY_SAFE: Record<HermesProposalTool, boolean> = {
  delete_event: true,
  delete_shopping_item: false,
  import_payment: true,
  create_subscription: true,
  add_subscription_price: false,
  update_subscription: false,
  record_subscription_cancellation: false,
  create_issue: false,
  replace_travel_note: true,
  replace_event_note: true,
  archive_mail: true,
  link_mail: true,
  create_schedule: true,
};

/** 取り消せない書き込みの確認で「削除」と分かる赤い見た目にするか。 */
export const DANGEROUS: Record<HermesProposalTool, boolean> = {
  delete_event: true,
  delete_shopping_item: true,
  import_payment: false,
  create_subscription: false,
  add_subscription_price: false,
  update_subscription: false,
  record_subscription_cancellation: false,
  create_issue: false,
  replace_travel_note: false,
  replace_event_note: false,
  archive_mail: false,
  link_mail: false,
  create_schedule: false,
};

// ---- 項目の定義 ----

/**
 * `repo`＝guchi-apps配下のリポジトリ名、`multiline`＝改行を残す本文、`labels`＝カンマ区切りで持つラベル名（#1281）、
 * `mailIds`＝カンマ区切りで持つメールID（#1320。IDにカンマは使えない）、
 * `weekdays`＝曜日を日→土の順に並べた文字列（「月金」）、`time`＝30分刻みの「HH:MM」（#1363）。
 */
type FieldKind = "text" | "int" | "number" | "date" | "bool" | "enum" | "repo" | "multiline" | "labels" | "mailIds" | "weekdays" | "time";
export type FieldValue = string | number | boolean | null;
export type FieldValues = Record<string, FieldValue>;

type FieldSpec = {
  key: string;
  label: string;
  kind: FieldKind;
  required: boolean;
  /** カードで直せるか。対象を指す識別子（予定のid・契約id・メールid）は直せない。 */
  editable: boolean;
  /** カードに出さない（AIDEへ渡すだけ）。 */
  hidden?: boolean;
  max?: number;
  min?: number;
  options?: readonly string[];
  /** 長すぎる値を切らずに読めない扱いにする（切ると中身が黙って消える欄。#1435）。 */
  noTruncate?: boolean;
};

const text = (key: string, label: string, required: boolean, max = 100, editable = true): FieldSpec => ({ key, label, kind: "text", required, editable, max });
const id = (key: string, label: string, kind: "text" | "int" = "text"): FieldSpec => ({ key, label, kind, required: true, editable: false, max: 320, min: 1 });
const date = (key: string, label: string, required: boolean): FieldSpec => ({ key, label, kind: "date", required, editable: true });
const int = (key: string, label: string, required: boolean, min: number, max: number): FieldSpec => ({ key, label, kind: "int", required, editable: true, min, max });
const num = (key: string, label: string, required: boolean, min = 0): FieldSpec => ({ key, label, kind: "number", required, editable: true, min });
const choice = (key: string, label: string, required: boolean, options: readonly string[]): FieldSpec => ({ key, label, kind: "enum", required, editable: true, options });
const flag = (key: string, label: string): FieldSpec => ({ key, label, kind: "bool", required: false, editable: true });

const hiddenId = (key: string, label: string): FieldSpec => ({ ...id(key, label), hidden: true });
const noteText = (kind: NoteKind): FieldSpec => ({ key: "text", label: "置き換えた後のメモ", kind: "multiline", required: true, editable: true, max: NOTE_LIMITS[kind], noTruncate: true });

const PRICE_FIELDS: FieldSpec[] = [
  num("amount", "1回あたりの請求額", true),
  choice("currency", "通貨", true, ["JPY", "USD"]),
  choice("billingCycle", "周期", true, ["MONTHLY", "YEARLY"]),
  int("billingInterval", "何か月・何年ごと", true, 1, 36),
  int("billingDay", "支払日", true, 1, 31),
  int("billingMonth", "支払い月（毎年払い）", false, 1, 12),
  date("effectiveFrom", "適用開始日", true),
];

/** 起票先のowner。AIDEの `create_issue` はownerを含まない名前だけを受ける。 */
export const ISSUE_OWNER = "guchi-apps";
/** AIDEは件名を200文字まで受ける。切ったときの「…」を足して200に収める。 */
const ISSUE_TITLE_MAX = 199;
/** AIDEが本文を切る長さ。 */
const ISSUE_BODY_MAX = 20_000;

const SPECS: Record<HermesProposalTool, FieldSpec[]> = {
  // 紐づけの値はどれも直させない（相手が違えばやめて頼み直す）。カードには引き直した紐づけ先とメールを出す
  link_mail: [
    { key: "messageId", label: "対象のメール", kind: "mailIds", required: true, editable: false, hidden: true, max: 1 },
    { key: "kind", label: "紐づけ先の種類", kind: "enum", required: true, editable: false, hidden: true, options: LINK_KINDS },
    { key: "targetId", label: "紐づけ先のid", kind: "text", required: true, editable: false, hidden: true, max: 120 },
    { key: "calendarId", label: "カレンダーのid", kind: "text", required: false, editable: false, hidden: true, max: 200 },
    { key: "date", label: "予定・移動の日付", kind: "date", required: false, editable: false, hidden: true },
  ],
  archive_mail: [{ key: "messageIds", label: "対象のメール", kind: "mailIds", required: true, editable: false, hidden: true }],
  create_schedule: [
    text("title", "名前", true, SCHEDULE_TITLE_MAX),
    { key: "days", label: "曜日", kind: "weekdays", required: true, editable: true },
    { key: "time", label: "時刻", kind: "time", required: true, editable: true },
    { key: "prompt", label: "頼む内容", kind: "multiline", required: true, editable: true, max: SCHEDULE_PROMPT_MAX },
  ],
  create_issue: [
    { key: "repo", label: "リポジトリ", kind: "repo", required: true, editable: true, max: 100 },
    text("title", "件名", true, ISSUE_TITLE_MAX),
    { key: "body", label: "内容", kind: "multiline", required: false, editable: true, max: ISSUE_BODY_MAX },
    { key: "labels", label: "ラベル", kind: "labels", required: false, editable: true },
  ],
  replace_travel_note: [hiddenId("travelId", "移動のid"), noteText("travel")],
  replace_event_note: [hiddenId("eventId", "予定のid"), hiddenId("calendarId", "カレンダーのid"), noteText("event")],
  delete_event: [id("eventId", "予定のid"), id("calendarId", "カレンダーのid"), id("title", "予定のタイトル")],
  // 項目名・区分はカードの削除前の確認に出すので、引数はidだけ
  delete_shopping_item: [hiddenId("itemId", "項目のid")],
  import_payment: [
    id("gmailMessageId", "元メールのid"),
    text("place", "支払先", true),
    text("name", "品目", true),
    num("amount", "金額（円・整数）", true, 1),
    date("date", "日付", true),
    text("usage", "使用量", false, 32),
    num("originalAmount", "外貨の金額", false, 0),
    text("originalCurrency", "外貨の通貨", false, 3),
    // 1通に別々の請求が複数あるときだけ入る「同じ金額の何件目か」（#1882）。AIDEへは `paymentLineKey()` に直して渡す
    { key: "line", label: "1通に複数の明細", kind: "int", required: false, editable: false, min: 1, max: 20 },
    { key: "confidence", label: "確信度", kind: "number", required: false, editable: false, hidden: true, min: 0 },
  ],
  create_subscription: [
    text("name", "サブスク名", true),
    text("paymentMethodName", "支払い方法", true, 50),
    date("startDate", "契約開始日", true),
    ...PRICE_FIELDS,
    text("planName", "プラン名", false),
    text("priceMemo", "料金のメモ", false, 300),
  ],
  add_subscription_price: [
    id("subscriptionId", "契約id", "int"),
    ...PRICE_FIELDS,
    text("planName", "プラン名", false),
    text("memo", "メモ", false, 300),
  ],
  update_subscription: [
    id("subscriptionId", "契約id", "int"),
    id("expectedName", "契約名（照合用）"),
    text("name", "新しい契約名", false),
    choice("category", "区分", false, ["SUBSCRIPTION", "INSURANCE", "TAX", "INSTALLMENT", "OTHER_FIXED_COST"]),
    text("memo", "メモ（全文を置き換え）", false, 1000),
    date("startDate", "契約開始日", false),
    date("endDate", "契約終了日", false),
    flag("autoRenew", "自動更新"),
    flag("cancelPlanned", "解約予定"),
    text("paymentMethodName", "新しい支払い方法", false, 50),
    date("paymentMethodEffectiveFrom", "支払い方法の適用開始日", false),
  ],
  record_subscription_cancellation: [
    id("subscriptionId", "契約id", "int"),
    id("expectedName", "契約名（照合用）"),
    choice("stage", "段階", true, ["considering", "procedure_completed"]),
    date("usableUntil", "利用できる最終日", false),
    date("completedOn", "手続きをした日", false),
    text("note", "メモ", false, 200),
  ],
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function validDate(value: unknown): string | null {
  if (typeof value !== "string" || !DATE_RE.test(value)) return null;
  const d = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value ? null : value;
}

function coerce(spec: FieldSpec, raw: unknown): FieldValue {
  switch (spec.kind) {
    case "text": {
      if (typeof raw === "number" && Number.isFinite(raw)) raw = String(raw);
      if (typeof raw !== "string") return null;
      const flat = flattenText(raw, spec.max ?? 100);
      return flat === "" ? null : flat;
    }
    case "int": {
      const n = typeof raw === "string" && /^\d+$/.test(raw.trim()) ? Number(raw) : raw;
      return typeof n === "number" && Number.isInteger(n) && n >= (spec.min ?? 0) && n <= (spec.max ?? Number.MAX_SAFE_INTEGER) ? n : null;
    }
    case "number": {
      const n = typeof raw === "string" && /^\d+(\.\d+)?$/.test(raw.trim()) ? Number(raw) : raw;
      if (spec.key === "amount" && spec.min === 1) return typeof n === "number" && Number.isInteger(n) && n >= 1 ? n : null;
      return typeof n === "number" && Number.isFinite(n) && n >= (spec.min ?? 0) ? n : null;
    }
    case "date":
      return validDate(raw);
    case "repo": {
      if (typeof raw !== "string") return null;
      const trimmed = raw.trim();
      const name = trimmed.startsWith(`${ISSUE_OWNER}/`) ? trimmed.slice(ISSUE_OWNER.length + 1) : trimmed;
      return /^[A-Za-z0-9._-]+$/.test(name) && !/^\.+$/.test(name) && name.length <= (spec.max ?? 100) ? name : null;
    }
    case "multiline": {
      if (typeof raw !== "string") return null;
      const cleaned = raw
        .replace(/\r\n?/g, "\n")
        .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "")
        .trim();
      if (spec.noTruncate && cleaned.length > (spec.max ?? ISSUE_BODY_MAX)) return null;
      return cleaned === "" ? null : cleaned.slice(0, spec.max ?? ISSUE_BODY_MAX);
    }
    case "labels": {
      const parts = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(/[,、]/) : [];
      const names = parts.filter((p): p is string => typeof p === "string").map((p) => flattenText(p, 50)).filter((p) => p !== "");
      return names.length > 0 ? [...new Set(names)].join(", ") : null;
    }
    case "mailIds": {
      const parts = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(",") : [];
      // 1件でも読めなければ全体を断る（頼まれた一部だけを黙って片付けない）
      if (!parts.every((p) => isMailMessageId(p) && p !== "." && p !== "..")) return null;
      const ids = [...new Set(parts as string[])];
      return ids.length > 0 && ids.length <= (spec.max ?? MAIL_ARCHIVE_MAX) ? ids.join(",") : null;
    }
    case "weekdays":
      return parseDaysText(raw);
    case "time":
      return parseTimeText(raw);
    case "bool":
      return typeof raw === "boolean" ? raw : null;
    case "enum": {
      const upper = typeof raw === "string" ? raw : null;
      return upper !== null && spec.options?.includes(upper) ? upper : null;
    }
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

export type Normalized = { values: FieldValues; missing: string[] };

/** 道具ごとの引数を検証する。読めない値はnullのまま（推測で埋めない）、必須で読めないものは `missing` に入る。 */
export function normalizeProposal(tool: HermesProposalTool, rawArgs: unknown): Normalized | null {
  const raw = asRecord(rawArgs);
  if (!raw) return null;
  const specs = SPECS[tool];
  const values: FieldValues = {};
  for (const spec of specs) values[spec.key] = coerce(spec, raw[spec.key]);
  if (typeof values.originalCurrency === "string") values.originalCurrency = values.originalCurrency.toUpperCase();
  if (tool === "import_payment" && typeof values.originalCurrency === "string" && !/^[A-Z]{3}$/.test(values.originalCurrency)) {
    values.originalCurrency = null;
  }
  // 外貨の金額と通貨は両方そろうときだけ使う
  if ((values.originalAmount === null) !== (values.originalCurrency === null)) {
    values.originalAmount = null;
    values.originalCurrency = null;
  }
  // 毎月払いに支払い月は無い
  if ("billingMonth" in values && values.billingCycle === "MONTHLY") values.billingMonth = null;

  const missing = specs.filter((s) => s.required && values[s.key] === null).map((s) => s.key);
  // 予定・移動は日付でないと引き直せない（タスクは一覧から探すので要らない）
  if (tool === "link_mail" && values.kind !== "task" && values.date === null) missing.push("date");
  if ("billingMonth" in values && values.billingCycle === "YEARLY" && values.billingMonth === null) missing.push("billingMonth");
  if (tool === "record_subscription_cancellation" && values.stage === "procedure_completed" && values.usableUntil === null) {
    missing.push("usableUntil");
  }
  if (tool === "update_subscription") {
    const changes = specs.filter((s) => s.editable && s.key !== "paymentMethodEffectiveFrom").some((s) => values[s.key] !== null);
    if (!changes) missing.push("name");
    if (values.paymentMethodName !== null && values.paymentMethodEffectiveFrom === null) missing.push("paymentMethodEffectiveFrom");
  }
  return { values, missing: [...new Set(missing)] };
}

/** 保存済みの値へ、カードで直した値を重ねる。直せない項目（対象を指す識別子）は無視する。 */
export function applyEdits(tool: HermesProposalTool, stored: FieldValues, edits: unknown): FieldValues {
  const raw = asRecord(edits);
  if (!raw) return stored;
  const merged: Record<string, unknown> = { ...stored };
  for (const spec of SPECS[tool]) {
    if (spec.editable && spec.key in raw) merged[spec.key] = raw[spec.key] === "" ? null : raw[spec.key];
  }
  return merged as FieldValues;
}

/** AIDEの道具へ渡す引数（検証済みの値から作る）。足りない欄があれば理由を返す。 */
export function buildToolArgs(
  tool: HermesProposalTool,
  values: FieldValues,
): { ok: true; args: Record<string, unknown> } | { ok: false; reason: string } {
  const normalized = normalizeProposal(tool, values);
  if (!normalized) return { ok: false, reason: "入力内容を読めませんでした。" };
  if (normalized.missing.length > 0) {
    const labels = normalized.missing.map((key) => SPECS[tool].find((s) => s.key === key)?.label ?? key);
    return { ok: false, reason: `${labels.join("・")}を入力してください。` };
  }
  const args: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(normalized.values)) {
    if (value !== null) args[key] = value;
  }
  // ラベルは配列で渡す。空欄なら渡さない（AIDEの既定ラベルが付く）
  if (tool === "create_issue" && typeof args.labels === "string") args.labels = args.labels.split(", ");
  if (tool === "import_payment") args.confidence = typeof args.confidence === "number" && args.confidence <= 1 ? args.confidence : 0.5;
  return { ok: true, args };
}

/**
 * 1通の領収書の明細を見分けるキー（#1882。asset-manager#2178・aide#1191）。同じメールでもキーが違えば別の支出になる。
 * 金額（外貨は元の金額）と、同じ金額の何件目かで作る。品目名は秘書の言い回しで変わり、頼み直しで二重に登録されるので使わない。
 */
export function paymentLineKey(args: Record<string, unknown>): string | null {
  const { line, amount, originalAmount, originalCurrency } = args;
  if (typeof line !== "number") return null;
  if (typeof originalAmount === "number" && typeof originalCurrency === "string") return `${originalCurrency}:${originalAmount}:${line}`;
  return typeof amount === "number" ? `JPY:${amount}:${line}` : null;
}

/**
 * 実際にAIDEへ送る引数。`line` を `lineKey` に直す。**保存する値（`buildToolArgs()` の結果）には使わない**——
 * 結果不明からの再実行は保存値から作り直すので、`line` が消えると2件目が重複扱いに戻る（#1882）。
 */
export function wireArgsFor(tool: HermesProposalTool, args: Record<string, unknown>): Record<string, unknown> {
  if (tool !== "import_payment") return args;
  const lineKey = paymentLineKey(args);
  const wire: Record<string, unknown> = { ...args, ...(lineKey ? { lineKey } : {}) };
  delete wire.line;
  return wire;
}

/** 紐づけの提案の値を読む。足りなければnull。 */
export function mailLinkQueryOf(values: FieldValues): { messageId: string; kind: LinkKind; targetId: string; calendarId: string | null; date: string | null } | null {
  const { messageId, kind, targetId, calendarId, date } = values;
  if (typeof messageId !== "string" || typeof targetId !== "string") return null;
  if (!(LINK_KINDS as readonly unknown[]).includes(kind)) return null;
  return {
    messageId,
    kind: kind as LinkKind,
    targetId,
    calendarId: typeof calendarId === "string" ? calendarId : null,
    date: typeof date === "string" ? date : null,
  };
}

/** 検証済みの値からアーカイブするメールIDを取り出す。 */
export function mailIdsOf(values: FieldValues): string[] {
  const joined = values.messageIds;
  return typeof joined === "string" && joined !== "" ? joined.split(",") : [];
}

// ---- 提案の取り込み ----

export type ProposalArgs = {
  values: FieldValues;
  summary: string;
  preview: DeletePreview | null;
  /** 削除前の確認（dryRun）が取れなかった。 */
  previewFailed: boolean;
  /** 紐づけ（#1388）の相手。AIDEから引き直して読めたものだけ。 */
  linkTarget?: ProposalLinkTarget | null;
  /** 紐づけの相手を確かめられなかった理由。 */
  linkError?: string | null;
  /** メモの置き換え（#1435）の前に読んだ、相手の題名と今のメモ。 */
  noteTarget?: ProposalNoteTarget | null;
  /** 今のメモを読めなかった理由。 */
  noteError?: string | null;
};

export type ProposalNoteTarget = { title: string; note: string };

export function isNoteTool(tool: HermesProposalTool): tool is "replace_travel_note" | "replace_event_note" {
  return tool === "replace_travel_note" || tool === "replace_event_note";
}

/** メモの置き換えの値から、読み書きする相手を取り出す。足りなければnull。 */
export function noteRefOf(tool: HermesProposalTool, values: FieldValues): { kind: NoteKind; targetId: string; calendarId: string | null } | null {
  if (tool === "replace_travel_note") return typeof values.travelId === "string" ? { kind: "travel", targetId: values.travelId, calendarId: null } : null;
  if (tool !== "replace_event_note") return null;
  return typeof values.eventId === "string" && typeof values.calendarId === "string" ? { kind: "event", targetId: values.eventId, calendarId: values.calendarId } : null;
}

export type ProposalLinkTarget = { kind: LinkKind; title: string; dateText: string | null; time: string | null };

export type IngestedProposal = { tool: HermesProposalTool; args: ProposalArgs; missing: string[] };

const SUMMARY_LIMIT = 120;

/**
 * ストリームの道具呼び出し（`tool.start`）から提案を読む。提案の道具でないもの・表に無い道具・形が読めないものは null（捨てる）。
 * Hermesは名前に `mcp_<サーバー>_` を付けることがあるので末尾で照合する。引数がJSON文字列で届く場合も読む。
 */
export function parseProposalEvent(name: unknown, rawArgs: unknown): IngestedProposal | null {
  if (typeof name !== "string" || !/(^|_)morrow_propose_action$/.test(name)) return null;
  let top: unknown = rawArgs;
  if (typeof top === "string") {
    try {
      top = JSON.parse(top);
    } catch {
      return null;
    }
  }
  const record = asRecord(top);
  if (!record) return null;
  const toolName = typeof record.tool === "string" ? currentToolName(record.tool.replace(/^mcp_+aide_+/, "")) : record.tool;
  if (!isHermesProposalTool(toolName)) return null;
  let toolArgs: unknown = record.args;
  if (typeof toolArgs === "string") {
    try {
      toolArgs = JSON.parse(toolArgs);
    } catch {
      return null;
    }
  }
  const normalized = normalizeProposal(toolName, toolArgs);
  if (!normalized) return null;
  const summary = typeof record.summary === "string" ? flattenText(record.summary, SUMMARY_LIMIT) : "";
  return { tool: toolName, args: { values: normalized.values, summary, preview: null, previewFailed: false }, missing: normalized.missing };
}

/**
 * メールの会話で出た家計簿の提案に元メールのidが無ければ、その会話のメールを入れる（#1326）。紐づけ（#1388）も同じ。
 * 無いと直せない必須欄が空のまま残り、「実行」を押せない。Hermesが書いた値があればそのまま使う。
 */
export function withSessionMail(proposal: IngestedProposal, mailId: string | null): IngestedProposal {
  if (proposal.tool === "link_mail" && mailId && proposal.args.values.messageId === null) {
    return {
      ...proposal,
      args: { ...proposal.args, values: { ...proposal.args.values, messageId: mailId } },
      missing: proposal.missing.filter((key) => key !== "messageId"),
    };
  }
  if (proposal.tool !== "import_payment" || !mailId || proposal.args.values.gmailMessageId !== null) return proposal;
  return {
    ...proposal,
    args: { ...proposal.args, values: { ...proposal.args.values, gmailMessageId: mailId } },
    missing: proposal.missing.filter((key) => key !== "gmailMessageId"),
  };
}

// ---- 予定の削除前の確認（dryRun） ----

export type DeletePreview = { title: string; when: string | null; calendar: string | null };

/** `delete_event` の `dryRun: true` の応答から「何を消すか」を読む。形が読めなければnull（その提案は実行させない）。 */
export function parseDeletePreview(json: unknown): DeletePreview | null {
  const top = asRecord(json);
  if (!top || top.ok === false || top.error) return null;
  const event = asRecord(top.event) ?? asRecord(top.target) ?? asRecord(top.wouldDelete) ?? top;
  const title = typeof event.title === "string" ? flattenText(event.title, 100) : "";
  if (title === "") return null;
  const day = typeof event.date === "string" ? event.date : typeof event.startDate === "string" ? event.startDate : null;
  const start = typeof event.startTime === "string" ? event.startTime : null;
  const end = typeof event.endTime === "string" ? event.endTime : null;
  const when = day ? `${day}${start ? ` ${start}${end ? `–${end}` : ""}` : "（終日）"}` : null;
  const calendar = typeof event.calendarName === "string" ? flattenText(event.calendarName, 60) : null;
  return { title, when, calendar };
}

/** 削除の前に、消える実物をMorrowが `dryRun` で確かめる道具。確かめられなければ実行させない。 */
export function needsDeletePreview(tool: HermesProposalTool): tool is "delete_event" | "delete_shopping_item" {
  return tool === "delete_event" || tool === "delete_shopping_item";
}

/** `delete_shopping_item` の `dryRun: true` の応答 `{ok, item}`（#1607）。区分を `when`、カテゴリと状態を `calendar` に出す。 */
export function parseShoppingDeletePreview(json: unknown): DeletePreview | null {
  const top = asRecord(json);
  if (!top || top.ok !== true) return null;
  const item = asRecord(top.item);
  if (!item || typeof item.name !== "string" || typeof item.wanted !== "boolean") return null;
  const title = flattenText(item.name, 100);
  if (title === "") return null;
  const category = typeof item.category === "string" ? flattenText(item.category, 60) : "";
  const detail = [category, item.purchased === true ? "購入済み" : ""].filter(Boolean).join("\u3000");
  return { title, when: item.wanted ? "欲しいもの" : "買うもの", calendar: detail || null };
}

// ---- 結果の読み替え ----

export type OutcomeKind = "done" | "duplicate" | "failed";
export type ToolOutcome = { kind: OutcomeKind; code: string; targetId: string | null; reason: string | null };

function idOf(...candidates: unknown[]): string | null {
  for (const c of candidates) {
    if (typeof c === "string" && c !== "") return c.slice(0, 191);
    if (typeof c === "number" && Number.isFinite(c)) return String(c);
  }
  return null;
}

function reasonOf(json: Record<string, unknown>): string | null {
  const reason = typeof json.reason === "string" ? json.reason : typeof json.message === "string" ? json.message : null;
  return reason ? flattenText(reason, 120) : null;
}

/** 道具の結果（JSON）を読み替える。形が読めないものは「失敗」に倒す（成功と取り違えない）。 */
export function readHermesOutcome(tool: HermesProposalTool, json: Record<string, unknown>): ToolOutcome {
  const status = typeof json.status === "string" ? json.status : null;
  const failed = (code: string): ToolOutcome => ({ kind: "failed", code, targetId: null, reason: reasonOf(json) });

  if (tool === "create_issue") {
    // AIDEは起票できなかった回も `isError` にせず `{ok:false, reason}` を返す。形が読めない回は成功と言わない
    if (json.ok === false) return failed("issueRejected");
    if (json.ok !== true) return failed("issueUnreadable");
    // 控え（`targetId`）にはGitHubのURLのまま残す。IssueDeckのURLへは表示のときに組み立てる（`issueLinkOf()`）
    const url = typeof json.url === "string" ? githubIssueUrlOf(json.url) : null;
    const dropped = Array.isArray(json.droppedLabels) && json.droppedLabels.length > 0;
    return { kind: "done", code: dropped ? "issueCreatedLabelsDropped" : "issueCreated", targetId: url, reason: null };
  }
  if (tool === "delete_shopping_item") {
    // 失敗も `isError` にせず `{ok:false}` で返る。削除できたと言えるのは `deleted: true` の回だけ
    if (json.ok !== true || json.deleted !== true) return failed("rejected");
    return { kind: "done", code: "shoppingDeleted", targetId: null, reason: null };
  }
  if (tool === "import_payment") {
    const receipt = idOf(json.receiptId);
    if (status === "imported") return { kind: "done", code: "imported", targetId: receipt, reason: null };
    if (status === "pendingReview") return { kind: "done", code: "pendingReview", targetId: receipt, reason: null };
    if (status === "duplicate") return { kind: "duplicate", code: "duplicate", targetId: receipt, reason: null };
    return failed(status === "ignored" ? "ignored" : "error");
  }
  if (json.ok === false || status === "error" || json.applied === false || json.kind === "conflict") return failed("rejected");
  if (tool === "delete_event") {
    return status === "dryRun" ? failed("rejected") : { kind: "done", code: "deleted", targetId: null, reason: null };
  }
  if (tool === "create_subscription") {
    if (status === "duplicateCandidates") return failed("duplicateCandidates");
    const sub = asRecord(json.subscription);
    return { kind: "done", code: "created", targetId: idOf(json.subscriptionId, json.id, sub?.id), reason: null };
  }
  const target = idOf(json.subscriptionId, json.id, asRecord(json.subscription)?.id);
  if (status === "unchanged") return { kind: "done", code: "unchanged", targetId: target, reason: null };
  return { kind: "done", code: "updated", targetId: target, reason: null };
}

export type IssueLink = { url: string; label: string };

const SCHEDULE_LINK: IssueLink = { url: "/schedules", label: "定期実行の一覧を開く" };

/** IssueDeckの本番のオリジン。作成したIssueのリンクはここの詳細へ向ける（#1312）。 */
export const ISSUE_DECK_ORIGIN = "https://issuedeck.gucchii.com";

const GITHUB_ISSUE_URL = /^https:\/\/github\.com\/guchi-apps\/([A-Za-z0-9._-]+)\/issues\/([1-9]\d{0,8})$/;

/** AIDEの `create_issue` が返したURLのうち、guchi-appsのIssueのURLだけを通す（控えに残す値）。 */
export function githubIssueUrlOf(url: string | null | undefined): string | null {
  const found = GITHUB_ISSUE_URL.exec(url ?? "");
  return found && found[1] !== "." && found[1] !== ".." ? found[0] : null;
}

/**
 * 作成したIssueのリンク（#1312）。控えのGitHubのURLから、IssueDeckの「リポジトリと番号で開く」入口
 * （`/issues/<owner>/<repo>/<番号>`。guchi-apps/issue-deck#5733）を組み立てる。IssueDeckの詳細URLは
 * GitHubのIssue IDを要るがMorrowは番号しか持たないため、IDへの解決と未同期のときの見え方はIssueDeck側が持つ。
 */
export function issueLinkOf(url: string | null | undefined): IssueLink | null {
  const valid = githubIssueUrlOf(url);
  const found = valid ? GITHUB_ISSUE_URL.exec(valid) : null;
  if (!found) return null;
  const [, repo, number] = found;
  return {
    url: `${ISSUE_DECK_ORIGIN}/issues/${ISSUE_OWNER}/${encodeURIComponent(repo)}/${number}`,
    label: `IssueDeckで ${ISSUE_OWNER}/${repo} #${number} を開く`,
  };
}

/** 紐づけたメールを開くリンク（控えの `targetId` はメールID）。 */
function mailLinkOf(mailId: string | null | undefined): IssueLink | null {
  return isMailMessageId(mailId) ? { url: `/mail/${encodeURIComponent(mailId)}?back=/chat`, label: "メールを開く" } : null;
}

function proposalMailIds(tool: HermesProposalTool, values: FieldValues): string[] {
  if (tool === "archive_mail") return mailIdsOf(values);
  return typeof values.messageId === "string" ? [values.messageId] : [];
}

/** 定期実行を登録した結果の一文。次回の日時は控え（`targetId`）のISO時刻から組み立てる。 */
function scheduleDoneText(nextRun: string | null | undefined): string {
  const at = nextRun ? new Date(nextRun) : null;
  return at && !Number.isNaN(at.getTime()) ? `定期実行を登録しました。次回: ${dateTimeLabel(at)}` : "定期実行を登録しました。";
}

const ISSUE_UNKNOWN_TEXT = "結果を確認できませんでした。GitHubで作られたかを確かめてください（二重作成を避けるため、再実行はできません）。";

const OUTCOME_TEXT: Record<string, string> = {
  noteReplaced: "メモを置き換えました。",
  noteAlready: "すでに同じ内容でした。変更はありません。",
  noteChanged: "メモがほかで変わっていたため、置き換えませんでした。チャットで頼み直してください。",
  noteUnreadable: "今のメモを読めなかったため、置き換えませんでした。",
  noteRejected: "置き換えできませんでした。何も変わっていません。",
  mailLinked: "メールを紐づけました。解除はメールの画面からできます。",
  alreadyLinked: "すでに紐づいていました。変更はありません。",
  mailLinkFailed: "紐づけできませんでした。何も変わっていません。",
  mailArchived: "アーカイブしました。戻すときは、メール画面の「最近のアーカイブ」から受信トレイへ戻せます。",
  mailArchivePartial: "一部のメールをアーカイブできませんでした。メール画面で確かめてください。",
  mailArchiveFailed: "アーカイブできませんでした。",
  issueCreated: "Issueを作成しました。",
  issueCreatedLabelsDropped: "Issueを作成しました。付けられなかったラベルがあるので、GitHubで確かめてください。",
  issueRejected: "作成できませんでした。もう一度作るには、チャットで頼み直してください。",
  issueUnreadable: "結果を読めませんでした。GitHubで作られたかを確かめてください。",
  imported: "家計簿へ取り込みました。",
  pendingReview: "取り込みました（Asset Managerで確認待ちです）。",
  duplicate: "同じメールの支出が取り込み済みのため、今回は登録していません。",
  deleted: "予定を削除しました。",
  shoppingDeleted: "買い物リストから削除しました。戻すときは、Notionのゴミ箱から戻せます。",
  created: "サブスクを登録しました。",
  updated: "更新しました。",
  unchanged: "すでに同じ内容でした。変更はありません。",
  scheduleLimit: "定期実行は5件までです。設定の「定期実行」で減らしてから、頼み直してください。",
  duplicateCandidates: "同名・類似名の契約があるため、登録しませんでした。",
  ignored: "Asset Managerが対象外と判断しました。",
  rejected: "実行できませんでした。何も変わっていません。",
  error: "実行できませんでした。",
  unknown: "結果を確認できませんでした。反映されたかをAsset Manager・カレンダーで確かめてください。",
  unknown_expired: "結果不明のまま期限が過ぎました。反映されたかを画面で確かめてください。",
};

export function outcomeMessage(status: ProposalStatus, outcome: string | null, tool?: HermesProposalTool): string | null {
  if (tool === "create_issue" && (status === "unknown" || outcome === "unknown_expired")) return ISSUE_UNKNOWN_TEXT;
  if (tool === "delete_shopping_item" && (status === "unknown" || outcome === "unknown_expired")) {
    return "結果を確認できませんでした。買い物リストで消えたかを確かめてください。";
  }
  if (tool === "archive_mail" && (status === "unknown" || outcome === "unknown_expired")) {
    return "結果を確認できませんでした。メール画面で確かめてください。";
  }
  if (tool && isNoteTool(tool) && (status === "unknown" || outcome === "unknown_expired")) {
    return "結果を確認できませんでした。予定・移動のメモを確かめてください。";
  }
  if (status === "cancelled") return "取り下げました。";
  if (status === "expired") return outcome && OUTCOME_TEXT[outcome] ? OUTCOME_TEXT[outcome]! : "期限（1時間）が過ぎたため押せません。同じことをするなら頼み直してください。";
  if (status === "executing") return "実行しています。このまま閉じても続きます。";
  if (status === "unknown") return OUTCOME_TEXT.unknown!;
  if (status === "pending") return null;
  return (outcome && OUTCOME_TEXT[outcome]) || (status === "done" ? "実行しました。" : "実行できませんでした。");
}

// ---- カード用の表示モデル ----

export type FieldView = {
  key: string;
  label: string;
  kind: FieldKind;
  value: FieldValue;
  editable: boolean;
  required: boolean;
  options: readonly string[] | null;
  /** 必須なのに読み取れなかった（「要確認」）。 */
  needsCheck: boolean;
};

/** アーカイブするメール。件名・差出人はDBに持たず、表示のたびに引く（引けなければnull）。 */
export type ProposalMail = { id: string; subject: string | null; from: string | null };

export type ProposalView = {
  id: string;
  tool: HermesProposalTool;
  label: string;
  danger: boolean;
  status: ProposalStatus;
  expiresAt: string;
  summary: string;
  fields: FieldView[];
  preview: DeletePreview | null;
  /** アーカイブの提案の対象（#1320）。それ以外はnull。 */
  mails: ProposalMail[] | null;
  /** 紐づけの提案の相手（#1388）。それ以外・確かめられないときはnull。 */
  linkTarget: ProposalLinkTarget | null;
  /** 紐づけの相手を確かめられなかった理由。 */
  linkError: string | null;
  /** メモの置き換え（#1435）の相手と今のメモ。それ以外・読めないときはnull。 */
  noteTarget: ProposalNoteTarget | null;
  noteError: string | null;
  /** 「実行」を押せるか。 */
  canExecute: boolean;
  /** 結果不明のあと「もう一度実行」を出してよいか（二重実行を止められる道具だけ）。 */
  canRetry: boolean;
  /** 「やめる」（取り下げ）を出すか。 */
  canCancel: boolean;
  message: string | null;
  /** 作成したIssueへのリンク（#1281）。 */
  link: IssueLink | null;
  /** 画面に出す理由（実行直後の応答でだけ入る。保存しない）。 */
  reason: string | null;
};

export type ProposalRow = {
  id: string;
  tool: string;
  status: string;
  expiresAt: Date;
  outcome: string | null;
  targetId?: string | null;
  args: unknown;
};

function readArgs(value: unknown): ProposalArgs | null {
  const rec = asRecord(value);
  const values = asRecord(rec?.values);
  if (!rec || !values) return null;
  return {
    values: values as FieldValues,
    summary: typeof rec.summary === "string" ? rec.summary : "",
    preview: (asRecord(rec.preview) as DeletePreview | null) ?? null,
    previewFailed: rec.previewFailed === true,
    linkTarget: (asRecord(rec.linkTarget) as ProposalLinkTarget | null) ?? null,
    linkError: typeof rec.linkError === "string" ? rec.linkError : null,
    noteTarget: (asRecord(rec.noteTarget) as ProposalNoteTarget | null) ?? null,
    noteError: typeof rec.noteError === "string" ? rec.noteError : null,
  };
}

export function readProposalArgs(value: unknown): ProposalArgs | null {
  return readArgs(value);
}

function lineText(line: FieldValue | undefined): string {
  return typeof line === "number" && line > 1 ? `この明細だけを登録（同じ金額の${line}件目）` : "この明細だけを登録";
}

export function proposalView(row: ProposalRow): ProposalView | null {
  const tool = currentToolName(row.tool);
  if (!isHermesProposalTool(tool)) return null;
  const status = row.status as ProposalStatus;
  const args = readArgs(row.args);
  const normalized = args ? normalizeProposal(tool, args.values) : null;
  const missing = new Set(normalized?.missing ?? []);
  const fields: FieldView[] = args
    ? SPECS[tool]
        .filter((s) => !s.hidden && !(s.key === "line" && typeof args.values.line !== "number"))
        .map((s) => ({
          key: s.key,
          label: s.label,
          kind: s.kind,
          value: s.key === "line" ? lineText(args.values.line) : (args.values[s.key] ?? null),
          editable: s.editable,
          required: s.required,
          options: s.options ?? null,
          needsCheck: missing.has(s.key),
        }))
    : [];
  const needsPreview = needsDeletePreview(tool);
  const live = status === "pending" && !!args;
  return {
    id: row.id,
    tool: tool,
    label: PROPOSAL_LABELS[tool],
    danger: DANGEROUS[tool],
    status,
    expiresAt: row.expiresAt.toISOString(),
    summary: args?.summary ?? "",
    fields,
    preview: args?.preview ?? null,
    mails: args && (tool === "archive_mail" || tool === "link_mail") ? proposalMailIds(tool, args.values).map((mailId) => ({ id: mailId, subject: null, from: null })) : null,
    linkTarget: tool === "link_mail" ? (args?.linkTarget ?? null) : null,
    linkError: tool === "link_mail" ? (args?.linkError ?? null) : null,
    noteTarget: isNoteTool(tool) ? (args?.noteTarget ?? null) : null,
    noteError: isNoteTool(tool) ? (args?.noteError ?? null) : null,
    canExecute: live && missing.size === 0 && (!isNoteTool(tool) || !!args?.noteTarget) && (!needsPreview || !!args?.preview) && (tool !== "link_mail" || !!args?.linkTarget),
    canRetry: status === "unknown" && RETRY_SAFE[tool] && !!args,
    canCancel: status === "pending" || status === "unknown",
    message: tool === "create_schedule" && status === "done" ? scheduleDoneText(row.targetId) : outcomeMessage(status, row.outcome, tool),
    link: status !== "done" ? null : tool === "create_issue" ? issueLinkOf(row.targetId) : tool === "create_schedule" ? SCHEDULE_LINK : tool === "link_mail" ? mailLinkOf(row.targetId) : null,
    reason: null,
  };
}

// ---- Hermesへの伝言 ----

const NOTE_VERB: Record<string, string> = {
  done: "実行しました",
  cancelled: "取り下げました",
  failed: "実行できませんでした",
  expired: "期限切れで実行されませんでした",
};

/** 次の発言の先頭に付ける、実行・取り下げの結果。値（金額・相手先・予定の内容）は入れない。 */
export function hermesNote(rows: { tool: string; status: string; outcome: string | null }[]): string {
  const lines: string[] = [];
  for (const row of rows) {
    const tool = currentToolName(row.tool);
    if (!isHermesProposalTool(tool)) continue;
    const verb = row.status === "done" && row.outcome === "duplicate" ? "同じメールの支出が取り込み済みのため、今回は登録しませんでした（重複）" : NOTE_VERB[row.status];
    if (verb) lines.push(`（Morrow: 提案「${PROPOSAL_LABELS[tool]}」を${verb}）`);
  }
  return lines.join("\n");
}
