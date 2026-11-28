/**
 * Hermesの道具名 → 日本語の表示名、結果カードの項目（#794。純粋）。
 *
 * 分類の正は `docs/hermes-actions.md`（読み取り／取り消せる書き込み〔自動〕）。**AIDEが道具を増やしたら、docsの表・profileの許可リストと揃える。**
 * 取り消せない書き込みは `morrow_propose_action` 経由の確認カードで、ここには出ない（`proposal-core.ts` の `PROPOSAL_LABELS`）。
 * 知らない道具は「その他の操作」と出す（名前をそのまま見せない）。
 */

/** 読み取り（自動）。 */
const READ_LABELS: Record<string, string> = {
  aide_schedule: "予定の確認",
  aide_tasks: "タスクの確認",
  aide_get_task: "タスクの確認",
  aide_get_travel: "移動の確認",
  aide_weather: "天気の確認",
  aide_current_location: "現在地の確認",
  aide_garbage_collection: "ごみ出しの確認",
  aide_balances: "残高の確認",
  aide_fixed_costs: "固定費の確認",
  aide_utility_bills: "光熱費の確認",
  aide_room_sensors: "部屋の状態の確認",
  aide_room_buttons: "部屋のボタンの確認",
  aide_aircon_status: "エアコンの状態の確認",
  aide_printer_status: "プリンターの状態の確認",
  aide_work_reports: "作業報告の確認",
  asset_manager_subscriptions: "サブスクの確認",
  asset_manager_salary_lookup: "給与の確認",
  kurashio_get_utility_bill: "光熱費の確認",
  kurashio_get_kepco_hourly: "電力使用量の確認",
  kurashio_utility_bill_contracts: "光熱費の契約の確認",
  aide_ping: "接続の確認",
  aide_connection_permissions: "接続の権限の確認",
  // 受信メールの読み取り（#1151・aide#905）。送信・下書き・整理の道具は持たせない
  aide_mail_search: "メールの検索",
  aide_mail_get: "メールの読み取り",
  // 買い物リスト（Notionの公式MCP。#1251）。Notionの道具名はハイフン区切り。profileの許可リストに載せるのはこの4本だけ
  "notion-fetch": "Notionの読み取り",
  "notion-query-data-sources": "買い物リストの確認",
  // Hermes組み込みの道具（#809）。AIDEの道具が読み込めていない回は、これらだけが並ぶ
  tool_search: "使える道具の検索",
  web_search: "ウェブ検索",
  web_extract: "ウェブページの読み取り",
};

/** 取り消せる書き込み（自動実行。実行後に結果カードを出す）。 */
const AUTO_WRITE_LABELS: Record<string, string> = {
  aide_create_task: "タスクを作成",
  aide_update_task: "タスクを更新",
  aide_complete_task: "タスクを完了",
  aide_reopen_task: "タスクを未完了に戻す",
  aide_skip_task: "タスクをスキップ",
  aide_unskip_task: "タスクのスキップを戻す",
  aide_create_travel: "移動を登録",
  aide_create_event: "予定を作成",
  aide_update_event: "予定を更新",
  aide_create_issue: "Issueを作成",
  aide_aircon_control: "エアコンを操作",
  // 買い物リスト（#1251）。Notionのページは画面から戻せる（ゴミ箱・版の履歴）ので取り消せる側
  "notion-create-pages": "買い物リストに追加",
  "notion-update-page": "買い物リストを更新",
};

const KNOWN: Record<string, string> = { ...READ_LABELS, ...AUTO_WRITE_LABELS };
const KNOWN_KEYS = Object.keys(KNOWN).sort((a, b) => b.length - a.length);

export const PROPOSE_TOOL_SUFFIX = /(^|_)morrow_propose_action$/;

/** Hermesは名前に `mcp_<サーバー>_` を付けることがあるので、既知の名前を末尾で照合する。知らなければ null。 */
export function knownToolKey(name: string | undefined | null): string | null {
  if (!name) return null;
  for (const key of KNOWN_KEYS) {
    if (name === key || name.endsWith(`_${key}`)) return key;
  }
  return null;
}

export function isProposeTool(name: string | undefined | null): boolean {
  return typeof name === "string" && PROPOSE_TOOL_SUFFIX.test(name);
}

export function isAutoWriteTool(name: string | undefined | null): boolean {
  const key = knownToolKey(name);
  return key !== null && key in AUTO_WRITE_LABELS;
}

/**
 * Hermes組み込みの道具のうち、`READ_LABELS`（#809）に無いもの（#814）。2026-11-08にmorrow profileの履歴で確認した名前。
 * 読み取りだけで台帳は触らないので自動書き込みには含めない（`isAutoWriteTool()` は変わらない）。
 */
const BUILTIN_LABELS: Record<string, string> = {
  tool_describe: "道具の使い方を確認",
  desktop_project: "プロジェクトを確認",
};

/** 末尾照合（`mcp_<サーバー>_` 付きにも対応）。長い名前を先に。 */
function builtinKey(name: string | undefined | null): string | null {
  if (!name) return null;
  for (const key of Object.keys(BUILTIN_LABELS)) {
    if (name === key || name.endsWith(`_${key}`)) return key;
  }
  return null;
}

/** `tool_call`（他の道具を呼ぶ中継）の先頭の呼び先の名前。読めなければ null。 */
function relayedName(name: string | undefined | null, rawArgs: unknown): string | null {
  if (!name || !(name === "tool_call" || name.endsWith("_tool_call"))) return null;
  const args = parseArgs(rawArgs);
  const calls = args?.calls;
  if (!Array.isArray(calls)) return null;
  const first: unknown = calls[0];
  if (typeof first !== "object" || first === null) return null;
  const inner = (first as Record<string, unknown>).name;
  return typeof inner === "string" && inner !== "" ? inner : null;
}

function parseArgs(rawArgs: unknown): Record<string, unknown> | null {
  let args: unknown = rawArgs;
  if (typeof args === "string") {
    try {
      args = JSON.parse(args);
    } catch {
      return null;
    }
  }
  return typeof args === "object" && args !== null && !Array.isArray(args) ? (args as Record<string, unknown>) : null;
}

/** 画面の表示名。`tool_call` の中継は呼び先の名前で引く。 */
export function toolLabel(name: string | undefined | null, rawArgs?: unknown): string {
  const inner = relayedName(name, rawArgs);
  if (inner) return toolLabel(inner);
  const key = knownToolKey(name);
  if (key) return KNOWN[key];
  const builtin = builtinKey(name);
  if (builtin) return BUILTIN_LABELS[builtin];
  return "その他の操作";
}

const HINT_LIMIT = 40;

/** 手掛かりを出す道具（Hermes組み込み＋メールの検索。表示名は `READ_LABELS`）。 */
const HINTED = new Set(["web_search", "web_extract", "tool_search", "aide_mail_search"]);

function quoted(text: string | null): string | null {
  const clipped = text === null ? null : clip(text);
  return clipped === null ? null : `「${clipped}」`;
}

function clip(text: string): string | null {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat === "") return null;
  return flat.length > HINT_LIMIT ? `${flat.slice(0, HINT_LIMIT)}…` : flat;
}

function firstString(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (Array.isArray(value) && typeof value[0] === "string") return value[0];
  return null;
}

/** URLはドメインだけ（パス・クエリは出さない）。読めなければ null。 */
function domainOf(raw: string): string | null {
  try {
    return new URL(raw).hostname || null;
  } catch {
    return null;
  }
}

/**
 * チップに添える短い手掛かり（検索語・読み込み先のドメイン）。無ければ null。
 * 画面のstateにだけ持つ。知らない道具は道具の名前を小さく添える（何の操作か手掛かりが無いため）。
 */
export function toolHint(name: string | undefined | null, rawArgs: unknown): string | null {
  if (!name) return null;
  const inner = relayedName(name, rawArgs);
  if (inner) return toolHint(inner, null);
  const known = knownToolKey(name);
  const builtin = known !== null && HINTED.has(known) ? known : known === null ? builtinKey(name) : null;
  if (known !== null && builtin === null) return null;
  if (builtin === null) return clip(name.replace(/^mcp_+/, ""));
  const args = parseArgs(rawArgs);
  if (!args) return null;
  // メールの検索（#1151）は検索語だけを出す（利用者の言葉かHermesが選んだ語。本文・差出人は出さない）。再検索の様子が分かる
  if (builtin === "web_search" || builtin === "aide_mail_search") {
    const q = firstString(args.query);
    return quoted(q);
  }
  if (builtin === "tool_search") {
    const q = firstString(args.queries) ?? firstString(args.query);
    return quoted(q);
  }
  if (builtin === "web_extract") {
    const url = firstString(args.urls) ?? firstString(args.url);
    return url ? domainOf(url) : null;
  }
  return null;
}

/** 結果カードに出す引数の項目名。ここに無い項目（冪等キー・version・ID類）は出さない。 */
const ARG_LABELS: Record<string, string> = {
  repo: "リポジトリ",
  title: "件名",
  name: "名称",
  date: "日付",
  startDate: "開始日",
  endDate: "終了日",
  dueDate: "期限",
  startTime: "開始",
  endTime: "終了",
  time: "時刻",
  allDay: "終日",
  location: "場所",
  destination: "行き先",
  origin: "出発地",
  memo: "メモ",
  note: "メモ",
  description: "内容",
  body: "内容",
  status: "状態",
  mode: "モード",
  temperature: "設定温度",
  tentative: "仮の予定",
  labels: "ラベル",
};

/** 起票先のowner。AIDEの `aide_create_issue` は owner を含まない名前だけを受ける（`guchi-apps` 固定）。 */
const REPO_OWNER = "guchi-apps";

export type ArgLine = { label: string; value: string };

/** 買い物リスト（Notion。#1251）の項目のうち、結果カードに出すもの。 */
const NOTION_PROPERTY_LABELS = ["項目", "カテゴリ", "優先度", "メモ", "購入済み"] as const;

/** Notionのチェックボックスの値（`__YES__`／`__NO__`）。 */
function notionValue(value: unknown): unknown {
  if (value === "__YES__") return true;
  if (value === "__NO__") return false;
  return value;
}

/**
 * Notionの道具（`notion-create-pages` の `pages[].properties`、`notion-update-page` の `properties`・`data.properties`）の
 * 引数から、買い物リストの項目を行にする。Notionの形でなければ空。
 */
function notionPropertyLines(args: Record<string, unknown>): ArgLine[] {
  const groups: Record<string, unknown>[] = [];
  const push = (v: unknown) => {
    if (typeof v === "object" && v !== null && !Array.isArray(v)) groups.push(v as Record<string, unknown>);
  };
  if (Array.isArray(args.pages)) {
    for (const page of args.pages) if (typeof page === "object" && page !== null) push((page as Record<string, unknown>).properties);
  }
  push(args.properties);
  if (typeof args.data === "object" && args.data !== null) push((args.data as Record<string, unknown>).properties);
  const lines: ArgLine[] = [];
  for (const props of groups) {
    for (const label of NOTION_PROPERTY_LABELS) {
      const value = show(notionValue(props[label]));
      if (value !== null) lines.push({ label, value });
      if (lines.length >= 6) return lines;
    }
  }
  return lines;
}

const VALUE_LIMIT = 80;

function show(value: unknown): string | null {
  if (typeof value === "string") {
    const flat = value.replace(/\s+/g, " ").trim();
    if (flat === "") return null;
    return flat.length > VALUE_LIMIT ? `${flat.slice(0, VALUE_LIMIT)}…` : flat;
  }
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "boolean") return value ? "はい" : "いいえ";
  return null;
}

/** 道具の引数を、結果カードの「何をどう変えたか」の行へ。JSON文字列で届く場合も読む。最大6行。 */
export function argLines(rawArgs: unknown): ArgLine[] {
  let args: unknown = rawArgs;
  if (typeof args === "string") {
    try {
      args = JSON.parse(args);
    } catch {
      return [];
    }
  }
  if (typeof args !== "object" || args === null || Array.isArray(args)) return [];
  const notion = notionPropertyLines(args as Record<string, unknown>);
  if (notion.length > 0) return notion;
  const lines: ArgLine[] = [];
  for (const [key, label] of Object.entries(ARG_LABELS)) {
    const raw = (args as Record<string, unknown>)[key];
    let value: string | null;
    if (key === "repo") {
      const name = show(raw);
      value = name === null ? null : name.includes("/") ? name : `${REPO_OWNER}/${name}`;
    } else if (key === "labels" && Array.isArray(raw)) {
      const names = raw.map((x) => show(x)).filter((x): x is string => x !== null);
      value = names.length > 0 ? show(names.join(", ")) : null;
    } else {
      value = show(raw);
    }
    if (value !== null) lines.push({ label, value });
    if (lines.length >= 6) break;
  }
  return lines;
}

const MAX_DEPTH = 5;
const HTTP_ERROR = /HTTP\s*([45]\d\d)/i;

/**
 * 結果に入れ子で含まれる値を平らに集める。文字列がJSONなら開く（Hermesは `{"result":"<JSON文字列>"}` や
 * MCPの `content[].text` のように包んで返すことがあり、形は決め打ちできない）。
 */
function nodesOf(value: unknown, depth = 0, out: unknown[] = []): unknown[] {
  if (depth > MAX_DEPTH || out.length > 200) return out;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        return nodesOf(JSON.parse(trimmed), depth + 1, out);
      } catch {
        // JSONでなければ文字列として扱う
      }
    }
    out.push(value);
    return out;
  }
  if (Array.isArray(value)) {
    for (const v of value) nodesOf(v, depth + 1, out);
    return out;
  }
  if (typeof value === "object" && value !== null) {
    out.push(value);
    for (const v of Object.values(value as Record<string, unknown>)) nodesOf(v, depth + 1, out);
  }
  return out;
}

function recordFailed(r: Record<string, unknown>): boolean {
  if (r.isError === true || r.ok === false || r.success === false) return true;
  if (typeof r.status === "string" && /^(error|failed|failure)$/i.test(r.status)) return true;
  if (typeof r.error === "string" && r.error !== "") return true;
  return typeof r.error === "object" && r.error !== null;
}

/** 道具の結果が失敗に見えるか。形が分からないときは false（成功扱いで赤を出さない）。 */
export function resultFailed(result: unknown): boolean {
  for (const node of nodesOf(result)) {
    if (typeof node === "string") {
      if (/^error\b/i.test(node.trim()) || HTTP_ERROR.test(node)) return true;
    } else if (recordFailed(node as Record<string, unknown>)) {
      return true;
    }
  }
  return false;
}

export type ResultSummary = {
  /** 失敗の短い理由（HTTPのステータス・エラー文）。失敗に見えないときは null。 */
  failure: string | null;
  /** 作成物のURL（GitHubのIssueなど）。https のものだけ。 */
  url: string | null;
  /** 作成物の番号（Issue番号など）。 */
  number: number | null;
};

const GITHUB_ISSUE_URL = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(?:issues|pull)\/(\d+)(?:[#?].*)?$/;
const REASON_LIMIT = 80;

/** 結果カードに添える要約（作成されたIssueのリンク・失敗の理由）。何も取れなければ null。 */
export function resultSummary(result: unknown): ResultSummary | null {
  let failure: string | null = null;
  let url: string | null = null;
  let number: number | null = null;
  const failed = resultFailed(result);
  for (const node of nodesOf(result)) {
    if (typeof node === "string") {
      const http = HTTP_ERROR.exec(node);
      if (failed && failure === null && http) failure = `HTTP ${http[1]}`;
      const found = /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(?:issues|pull)\/\d+/.exec(node);
      if (found && url === null) url = found[0];
      continue;
    }
    const r = node as Record<string, unknown>;
    if (failed && failure === null) {
      const text = [r.error, r.message, r.reason].find((x): x is string => typeof x === "string" && x.trim() !== "");
      if (text) failure = clipReason(text);
    }
    for (const key of ["url", "html_url", "issueUrl"]) {
      const v = r[key];
      if (url === null && typeof v === "string" && GITHUB_ISSUE_URL.test(v)) url = v;
    }
    if (number === null && typeof r.number === "number" && Number.isInteger(r.number) && r.number > 0) number = r.number;
  }
  if (url !== null && number === null) number = Number(GITHUB_ISSUE_URL.exec(url)?.[1] ?? "") || null;
  if (failure === null && failed) failure = "理由は分かりません";
  if (failure === null && url === null && number === null) return null;
  return { failure: failed ? failure : null, url: failed ? null : url, number: failed ? null : number };
}

function clipReason(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > REASON_LIMIT ? `${flat.slice(0, REASON_LIMIT)}…` : flat;
}
