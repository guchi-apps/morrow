import { LEGACY_TOOL_NAME_ENTRIES } from "./legacy-tool-names.ts";

/**
 * Hermesの道具名 → 日本語の表示名、結果カードの項目（#794。純粋）。
 *
 * 分類の正は `docs/hermes-actions.md`（読み取り／取り消せる書き込み〔自動〕）。**AIDEが道具を増やしたら、docsの表・profileの許可リストと揃える。**
 * 取り消せない書き込みは `morrow_propose_action` 経由の確認カードで、ここには出ない（`proposal-core.ts` の `PROPOSAL_LABELS`）。
 * 知らない道具は「その他の操作」と出す（名前をそのまま見せない）。
 */

/** 読み取り（自動）。 */
const READ_LABELS: Record<string, string> = {
  list_events: "予定の確認",
  list_tasks: "タスクの確認",
  get_task: "タスクの確認",
  get_travel: "移動の確認",
  get_event_note: "予定のメモの確認",
  get_weather: "天気の確認",
  get_current_location: "現在地の確認",
  get_garbage_collection: "ごみ出しの確認",
  get_balances: "残高の確認",
  // #1598・aide#1020。Asset Managerの金融情報
  get_ledger_balances: "口座の残高の確認",
  get_investment_performance: "投資資産の確認",
  get_subscription_breakdown: "定期払いの割合の確認",
  list_credit_cards: "クレジットカードの確認",
  list_card_withdrawals: "引き落とし予定の確認",
  get_fixed_costs: "固定費の確認",
  get_utility_bill_trend: "光熱費の確認",
  get_room_sensors: "部屋の状態の確認",
  list_room_buttons: "部屋のボタンの確認",
  get_aircon_status: "エアコンの状態の確認",
  get_printer_status: "プリンターの状態の確認",
  list_work_reports: "作業報告の確認",
  list_subscriptions: "サブスクの確認",
  get_salary: "給与の確認",
  get_utility_bill: "光熱費の確認",
  get_hourly_power_usage: "電力使用量の確認",
  list_utility_bill_contracts: "光熱費の契約の確認",
  ping: "接続の確認",
  get_connection_permissions: "接続の権限の確認",
  // 受信メールの読み取り（#1151・aide#905）。送信・下書き・整理の道具は持たせない
  search_mail: "メールの検索",
  get_mail: "メールの読み取り",
  // 買い物リスト（#1258・aide#926）。AIDEが対象のデータベースを固定する
  list_shopping_items: "買い物リストの確認",
  // 活動記録（#1287・aide#939。YoteiFlow）
  get_activity_status: "活動記録の状態の確認",
  list_activity_records: "活動記録の一覧の確認",
  // 各アプリの目録と取得（#1600・aide#1023）。`query_data` は引数の `app` を表示名に使う（`toolLabel()`）
  list_data_sources: "アプリの情報の目録を確認",
  query_data: "アプリの情報の確認",
  // Hermes組み込みの道具（#809）。AIDEの道具が読み込めていない回は、これらだけが並ぶ
  tool_search: "使える道具の検索",
  web_search: "ウェブ検索",
  web_extract: "ウェブページの読み取り",
  // 選択肢つきの質問（#1150）。質問そのものはカードで出る
  clarify: "質問",
};

/** 取り消せる書き込み（自動実行。実行後に結果カードを出す）。 */
const AUTO_WRITE_LABELS: Record<string, string> = {
  create_task: "タスクを作成",
  update_task: "タスクを更新",
  complete_task: "タスクを完了",
  reopen_task: "タスクを未完了に戻す",
  skip_task: "タスクをスキップ",
  unskip_task: "タスクのスキップを戻す",
  create_travel: "移動を登録",
  create_event: "予定を作成",
  update_event: "予定を更新",
  // #1435。行が消えない追記だけが自動。置き換えは確認カード
  append_travel_note: "移動のメモに追記",
  append_event_note: "予定のメモに追記",
  // #1281から起票は提案（確認カード）。ここは許可リストに残っている間の直接呼び出しと、過去の会話の表示用
  create_issue: "Issueを作成",
  control_aircon: "エアコンを操作",
  add_shopping_item: "買い物リストに追加",
  mark_shopping_item_purchased: "買い物リストを更新",
  // #1607。削除は確認カード（提案）なのでここに無い
  update_shopping_item: "買い物リストの項目を編集",
  start_activity: "活動の記録を開始",
  stop_activity: "活動の記録を停止",
  update_running_activity: "記録中の開始時刻を修正",
  update_activity_record: "活動記録を修正",
  // #1863・aide#1154。趣味の話から足すクラシオの島の飾り。頼まれていなくても自動で呼ぶ唯一の書き込み（SOUL）
  add_island_item: "島に飾りを追加",
};

const KNOWN: Record<string, string> = { ...READ_LABELS, ...AUTO_WRITE_LABELS };
/** 照合する名前 → 今の名前。改名前の名前（改名前の会話に残る）も引けるようにする。長い名前を先に。 */
const KNOWN_ALIASES: readonly (readonly [string, string])[] = [
  ...Object.keys(KNOWN).map((key) => [key, key] as const),
  ...LEGACY_TOOL_NAME_ENTRIES.filter(([, current]) => current in KNOWN),
].sort((a, b) => b[0].length - a[0].length);

/** 読み取りと分かっている道具の名前。無人の定期実行（#1363）が通してよい一覧。 */
export function readToolKeys(): readonly string[] {
  return Object.keys(READ_LABELS);
}

export const PROPOSE_TOOL_SUFFIX = /(^|_)morrow_propose_action$/;

/** Hermesは名前に `mcp_<サーバー>_` を付けることがあるので、既知の名前を末尾で照合する。知らなければ null。 */
export function knownToolKey(name: string | undefined | null): string | null {
  if (!name) return null;
  for (const [alias, key] of KNOWN_ALIASES) {
    if (name === alias || name.endsWith(`_${alias}`)) return key;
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

/** `tool_call`（他の道具を呼ぶ中継）の先頭の呼び先（名前と引数）。読めなければ null。 */
function relayedCall(name: string | undefined | null, rawArgs: unknown): { name: string; args: unknown } | null {
  if (!name || !(name === "tool_call" || name.endsWith("_tool_call"))) return null;
  const args = parseArgs(rawArgs);
  const calls = args?.calls;
  if (!Array.isArray(calls)) return null;
  const first: unknown = calls[0];
  if (typeof first !== "object" || first === null) return null;
  const { name: inner, arguments: innerArgs } = first as Record<string, unknown>;
  return typeof inner === "string" && inner !== "" ? { name: inner, args: innerArgs } : null;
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

/** AIDEの接続先の名前の形（aide `AIDE_DATA_APPS`）。この形だけを画面に出す。 */
const DATA_APP_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/;

/** `query_data` がどのアプリを見たか。アプリが増えてもMorrowを変えないよう、引数の名前をそのまま使う。 */
function dataAppLabel(rawArgs: unknown): string | null {
  const app = parseArgs(rawArgs)?.app;
  return typeof app === "string" && DATA_APP_NAME.test(app) ? `${app}の情報の確認` : null;
}

/** 画面の表示名。`tool_call` の中継は呼び先の名前で引く。 */
export function toolLabel(name: string | undefined | null, rawArgs?: unknown): string {
  const inner = relayedCall(name, rawArgs);
  if (inner) return toolLabel(inner.name, inner.args);
  const key = knownToolKey(name);
  if (key === "query_data") return dataAppLabel(rawArgs) ?? KNOWN[key];
  if (key) return KNOWN[key];
  const builtin = builtinKey(name);
  if (builtin) return BUILTIN_LABELS[builtin];
  return "その他の操作";
}

const HINT_LIMIT = 40;

/** 手掛かりを出す道具（Hermes組み込み＋メールの検索。表示名は `READ_LABELS`）。 */
const HINTED = new Set(["web_search", "web_extract", "tool_search", "search_mail"]);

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
  const inner = relayedCall(name, rawArgs);
  if (inner) return toolHint(inner.name, null);
  const known = knownToolKey(name);
  const builtin = known !== null && HINTED.has(known) ? known : known === null ? builtinKey(name) : null;
  if (known !== null && builtin === null) return null;
  if (builtin === null) return clip(name.replace(/^mcp_+/, ""));
  const args = parseArgs(rawArgs);
  if (!args) return null;
  // メールの検索（#1151）は検索語だけを出す（利用者の言葉かHermesが選んだ語。本文・差出人は出さない）。再検索の様子が分かる
  if (builtin === "web_search" || builtin === "search_mail") {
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
  // 活動記録（#1287）の対象の現在の項目名。新しい項目名（`title`）より先に出す
  expectedTitle: "対象",
  title: "件名",
  // タスクの期限と予定日（#1443。AIDEの `create_task`・`update_task`）
  due: "期限",
  planned: "予定日",
  name: "名称",
  // 買い物リスト（#1280・aide#938）の区分
  wanted: "区分",
  date: "日付",
  startDate: "開始日",
  endDate: "終了日",
  dueDate: "期限",
  startTime: "開始",
  endTime: "終了",
  startedAt: "開始",
  endedAt: "終了",
  start: "開始",
  end: "終了",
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
  category: "カテゴリ",
  priority: "優先度",
  purchased: "購入済み",
  labels: "ラベル",
  // 島の飾り（#1863）。絵（`art`）・種類・冪等キーは出さない
  afloat: "海に浮かべる",
};

/** 起票先のowner。AIDEの `create_issue` は owner を含まない名前だけを受ける（`guchi-apps` 固定）。 */
const REPO_OWNER = "guchi-apps";

export type ArgLine = { label: string; value: string };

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

/** 買い物リストの区分の呼び名（#1280）。AIDEの `wanted` は true＝欲しいもの、false＝買うもの。 */
function shoppingListName(wanted: boolean): string {
  return wanted ? "欲しいもの" : "買うもの";
}

const TASK_DATE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/;
const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];
const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

/**
 * タスクの期限・予定日を `2026年12月31日（木） 15:00` の形へ（#1443）。時差つきの時刻は日本時間に直し、
 * 時差の無い時刻は書かれたまま読む。読めない形は null（呼び出し側が元の文字列を出す）。
 */
function taskDateText(raw: string): string | null {
  const m = TASK_DATE.exec(raw.trim());
  if (!m) return null;
  const [, year, month, day, hour, minute, offset] = m;
  const written = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour ?? 0), Number(minute ?? 0)));
  // 2月30日などは別の日へ繰り上がるので、読めない扱いにする
  if (written.toISOString().slice(0, 10) !== `${year}-${month}-${day}`) return null;
  let at = written;
  if (offset) {
    const instant = Date.parse(raw.trim().replace(" ", "T"));
    if (Number.isNaN(instant)) return null;
    at = new Date(instant + JST_OFFSET_MS);
  }
  const date = `${at.getUTCFullYear()}年${at.getUTCMonth() + 1}月${at.getUTCDate()}日（${WEEKDAYS[at.getUTCDay()]}）`;
  return hour === undefined ? date : `${date} ${at.toISOString().slice(11, 16)}`;
}

/**
 * 道具の引数を、結果カードの「何をどう変えたか」の行へ。JSON文字列で届く場合も読む。最大6行。
 * `toolName` は、nullが「外した」を意味する道具（`update_task`）を見分けるために使う。
 */
export function argLines(rawArgs: unknown, toolName?: string | null): ArgLine[] {
  let args: unknown = rawArgs;
  if (typeof args === "string") {
    try {
      args = JSON.parse(args);
    } catch {
      return [];
    }
  }
  if (typeof args !== "object" || args === null || Array.isArray(args)) return [];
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
    } else if (key === "due" || key === "planned") {
      const text = show(raw);
      if (raw === null && knownToolKey(toolName) === "update_task") value = "解除";
      else value = text === null ? null : (taskDateText(text) ?? text);
    } else if ((key === "category" || key === "memo") && raw === null && knownToolKey(toolName) === "update_shopping_item") {
      value = "消去";
    } else if (key === "afloat") {
      value = raw === true ? "はい" : null;
    } else if (key === "wanted") {
      value = typeof raw === "boolean" ? shoppingListName(raw) : null;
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
  /** 成功でも結果を読まないと分からないこと（買い物リスト・活動記録の対象と、変えなかった理由）。 */
  note: string | null;
  /** メモの追記（#1435）の前後。画面で今回の追記を色分けする。それ以外はnull。 */
  memo?: { before: string; after: string } | null;
};

const GITHUB_ISSUE_URL = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(?:issues|pull)\/(\d+)(?:[#?].*)?$/;
const REASON_LIMIT = 80;

/**
 * 買い物リストの道具（#1258・aide#926）の応答。追加は `created`、購入済みは `changed` と、どちらも `item.name` を返す。
 * 同名があって追加しなかった回も成功で返るので、ここで出し分ける。形が違えば null。
 */
function shoppingNote(r: Record<string, unknown>, toolName?: string | null): string | null {
  const item = r.item;
  if (r.ok !== true || typeof item !== "object" || item === null) return null;
  const { name, id, purchased, wanted } = item as Record<string, unknown>;
  const shown = typeof name === "string" ? clip(name) : null;
  if (shown === null) return null;
  const target = `「${shown}」`;
  if (typeof r.created === "boolean") {
    if (r.created) return null;
    if (typeof id === "string") {
      // 同名の判定は区分をまたぐので、頼んだ区分と違う側にあることがある
      const where = typeof wanted === "boolean" ? `「${shoppingListName(wanted)}」に` : "";
      return `同じ名前の未購入が${where}あるため、追加していません: ${target}`;
    }
    return `下見だけで、追加していません: ${target}`;
  }
  if (typeof r.changed !== "boolean" || typeof purchased !== "boolean") return null;
  // 編集（#1607）の応答は購入済みの付け外しと同じ形なので、道具名で分ける。`item.name` は変更後の項目名
  if (knownToolKey(toolName) === "update_shopping_item") {
    if (r.dryRun === true) return `下見だけで、変更していません: ${target}`;
    return r.changed ? `${target}を直しました` : `${target}はすでに同じ内容です`;
  }
  if (r.dryRun === true) return `下見だけで、変更していません: ${target}`;
  const state = purchased ? "購入済み" : "未購入";
  return r.changed ? `${target}を${state}にしました` : `${target}はすでに${state}です`;
}

/**
 * 活動記録の開始（#1287・aide#939）の応答 `{ok, status, running, saved}`。同じ項目を記録中の回は成功のまま何もせず、
 * 別の項目の記録中は保存して切り替える。登録済みの項目（`presetId`）で始めた回は引数に項目名が無いので、ここで出す。
 * 形が違えば null。
 */
function activityNote(r: Record<string, unknown>): string | null {
  if (r.ok !== true || (r.status !== "started" && r.status !== "already_running")) return null;
  const running = r.running;
  if (typeof running !== "object" || running === null) return null;
  const title = (running as Record<string, unknown>).title;
  const shown = typeof title === "string" ? clip(title) : null;
  if (shown === null) return null;
  const target = `「${shown}」`;
  if (r.status === "already_running") return `${target}はすでに記録中のため、何も変えていません`;
  return r.saved ? `${target}の記録を始め、それまでの記録は保存しました` : `${target}の記録を始めました`;
}

/** `append_*_note` の応答 `{ok, note, previousNote}`（aide#974）。形が違えば null。 */
function memoChange(r: Record<string, unknown>): { before: string; after: string } | null {
  if (r.ok !== true || typeof r.note !== "string" || typeof r.previousNote !== "string") return null;
  return { before: r.previousNote, after: r.note };
}

/**
 * 島の飾りの追加（#1863・aide#1154）の応答 `{status, id}`、失敗は `{status, reason}`。
 * 同じキーの再送は成功のまま何も増えないので出し分ける。形が違えば null。
 */
function islandNote(r: Record<string, unknown>): string | null {
  if (r.status === "duplicate") return "同じ飾りを受付済みのため、追加していません";
  return null;
}

/** 失敗した飾りの追加の理由。Hermesは応答のJSONを `error` の文字列に包むので、素の `reason` を先に拾う。 */
function islandFailure(result: unknown): string | null {
  for (const node of nodesOf(result)) {
    if (typeof node !== "object" || node === null) continue;
    const { status, reason } = node as Record<string, unknown>;
    if (typeof status === "string" && typeof reason === "string" && reason.trim() !== "") return clipReason(reason);
  }
  return null;
}

/** 結果カードに添える要約（作成されたIssueのリンク・失敗の理由・買い物リスト・活動記録の対象）。何も取れなければ null。 */
export function resultSummary(result: unknown, toolName?: string | null): ResultSummary | null {
  let failure: string | null = null;
  let url: string | null = null;
  let number: number | null = null;
  let note: string | null = null;
  let memo: { before: string; after: string } | null = null;
  const failed = resultFailed(result);
  const island = knownToolKey(toolName) === "add_island_item";
  if (island && failed) failure = islandFailure(result);
  for (const node of nodesOf(result)) {
    if (typeof node === "string") {
      const http = HTTP_ERROR.exec(node);
      if (failed && failure === null && http) failure = `HTTP ${http[1]}`;
      const found = /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(?:issues|pull)\/\d+/.exec(node);
      if (found && url === null) url = found[0];
      continue;
    }
    const r = node as Record<string, unknown>;
    if (!failed && note === null) note = shoppingNote(r, toolName) ?? activityNote(r);
    if (!failed && note === null && island) note = islandNote(r);
    if (!failed && memo === null) memo = memoChange(r);
    // 活動記録の4本は `dryRun` を持ち、`{ok, dryRun, wouldSend}` を返す（#1287）
    if (!failed && note === null && r.dryRun === true && "wouldSend" in r) note = "下見だけで、変更していません";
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
  if (failure === null && url === null && number === null && note === null && memo === null) return null;
  return { failure: failed ? failure : null, url: failed ? null : url, number: failed ? null : number, note, ...(memo ? { memo } : {}) };
}

function clipReason(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > REASON_LIMIT ? `${flat.slice(0, REASON_LIMIT)}…` : flat;
}
