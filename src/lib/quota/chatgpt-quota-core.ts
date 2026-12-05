/**
 * ChatGPTサブスクの残り枠（#1444）。AIDEの `get_service_quotas` の応答から、ChatGPTの「5時間」「週間」の2枠だけを取り出す。
 * **DB・Prismaに触れない純粋な部分**（画面からもimportする）。取得は `chatgpt-quota.ts`。
 *
 * 値の正はops-dashboardが集めているもので、AIDEはそれをそのまま返すだけ（応答の `note`）。Morrowは保存しない。
 * 応答の形は2026-12-05に実物を呼んで確認した（`test/chatgpt-quota.test.ts` に実例を置いている）。
 */

export type QuotaWindowKey = "5h" | "week";

export type QuotaWindow = {
  key: QuotaWindowKey;
  /** 0〜100。 */
  remainingPercent: number;
  /** ISO8601。分からなければnull。 */
  resetsAt: string | null;
  /** 枠の長さ（秒）。分からなければnull。 */
  windowSeconds: number | null;
};

export type ChatgptQuota =
  | { status: "ok"; windows: QuotaWindow[]; fetchedAt: string | null }
  | { status: "unconnected" }
  | { status: "failed"; reason: string };

export const QUOTA_WINDOWS: readonly { key: QuotaWindowKey; short: string; label: string }[] = [
  { key: "5h", short: "5h", label: "5時間" },
  { key: "week", short: "週", label: "週間" },
];

/** 残りがこれ以下で橙・赤（AIDEの `problems` の warn・danger と同じ閾値）。 */
export const WARN_REMAINING_PERCENT = 35;
export const DANGER_REMAINING_PERCENT = 15;

function windowKeyOf(name: string): QuotaWindowKey | null {
  if (!/^ChatGPT\b/i.test(name.trim())) return null;
  if (name.includes("5時間")) return "5h";
  if (name.includes("週")) return "week";
  return null;
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * 応答を読む。ChatGPTの枠が1つも無ければ `failed`（「余裕がある」と混ぜない。#214）。
 * 理由は `unavailable` にあればそれを使う。
 */
export function parseChatgptQuota(json: unknown): ChatgptQuota {
  if (!json || typeof json !== "object") return { status: "failed", reason: "応答を読めませんでした" };
  const record = json as Record<string, unknown>;
  if (record.configured === false) return { status: "failed", reason: "AIDEで残枠の取得が設定されていません" };

  const windows: QuotaWindow[] = [];
  for (const item of Array.isArray(record.quotas) ? record.quotas : []) {
    if (!item || typeof item !== "object") continue;
    const quota = item as Record<string, unknown>;
    if (typeof quota.name !== "string") continue;
    const key = windowKeyOf(quota.name);
    const remaining = finiteOrNull(quota.remainingPercent);
    if (!key || remaining === null || windows.some((w) => w.key === key)) continue;
    windows.push({
      key,
      remainingPercent: Math.min(100, Math.max(0, remaining)),
      resetsAt: typeof quota.resetsAt === "string" && !Number.isNaN(Date.parse(quota.resetsAt)) ? quota.resetsAt : null,
      windowSeconds: finiteOrNull(quota.windowSeconds),
    });
  }

  if (windows.length === 0) {
    const unavailable = Array.isArray(record.unavailable) ? record.unavailable : [];
    const reason = unavailable.map((u) => (typeof u === "string" ? u : (u as { message?: unknown })?.message)).find((m) => typeof m === "string");
    return { status: "failed", reason: typeof reason === "string" && reason ? reason : "ChatGPTの残枠が届いていません" };
  }

  windows.sort((a, b) => QUOTA_WINDOWS.findIndex((w) => w.key === a.key) - QUOTA_WINDOWS.findIndex((w) => w.key === b.key));
  const fetchedAt = [record.aiUsageFetchedAt, record.checkedAt].find((v): v is string => typeof v === "string" && !Number.isNaN(Date.parse(v)));
  return { status: "ok", windows, fetchedAt: fetchedAt ?? null };
}

export type QuotaLevel = "ok" | "warn" | "danger";

export type GaugeValue = {
  /** 使った割合（0〜100）。 */
  used: number;
  remaining: number;
  /** 枠の時間がどこまで進んだか（0〜100）。分からなければnull。 */
  elapsed: number | null;
  level: QuotaLevel;
};

export function levelOf(remainingPercent: number): QuotaLevel {
  if (remainingPercent <= DANGER_REMAINING_PERCENT) return "danger";
  if (remainingPercent <= WARN_REMAINING_PERCENT) return "warn";
  return "ok";
}

/**
 * ゲージに描く値。**リセット時刻を過ぎた枠はnull**（リセット後の使用量は分からないので、古い値で塗らない）。
 */
export function gaugeValueOf(window: QuotaWindow | undefined, now: number): GaugeValue | null {
  if (!window) return null;
  const resetsAt = window.resetsAt ? Date.parse(window.resetsAt) : null;
  if (resetsAt !== null && resetsAt <= now) return null;
  let elapsed: number | null = null;
  if (resetsAt !== null && window.windowSeconds !== null && window.windowSeconds > 0) {
    const durationMs = window.windowSeconds * 1000;
    elapsed = Math.min(100, Math.max(0, ((durationMs - (resetsAt - now)) / durationMs) * 100));
  }
  return { used: 100 - window.remainingPercent, remaining: window.remainingPercent, elapsed, level: levelOf(window.remainingPercent) };
}

/** 「あと1時間35分」。1分未満は「まもなく」。 */
export function formatUntil(resetsAt: string, now: number): string {
  const minutes = Math.floor((Date.parse(resetsAt) - now) / 60_000);
  if (minutes < 1) return "まもなく";
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const rest = minutes % 60;
  if (days > 0) return `あと${days}日${hours > 0 ? `${hours}時間` : ""}`;
  if (hours > 0) return `あと${hours}時間${rest > 0 ? `${rest}分` : ""}`;
  return `あと${rest}分`;
}

const JST = "Asia/Tokyo";

/** リセット時刻。今日なら「0:59」、それ以外は「12月10日(木) 16:44」（日本時間）。 */
export function formatResetAt(resetsAt: string, now: number): string {
  const at = new Date(resetsAt);
  const day = (d: Date) => d.toLocaleDateString("ja-JP", { timeZone: JST });
  const time = at.toLocaleTimeString("ja-JP", { timeZone: JST, hour: "numeric", minute: "2-digit" });
  if (day(at) === day(new Date(now))) return time;
  const date = at.toLocaleDateString("ja-JP", { timeZone: JST, month: "long", day: "numeric", weekday: "short" });
  return `${date} ${time}`;
}
