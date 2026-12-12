import { mergeCalendarChoices, parseCalendarChoices, type CalendarChoice } from "@/lib/mail/link-core";
import { callToolJson, connectedServerFor } from "@/lib/mcp/direct-call";

/** 候補を探す期間（`list_events` は1回14日まで）。予定のあるカレンダーしか見えないので、前後2週間ずつ引いて取りこぼしを減らす（#1632）。 */
const WINDOWS = [
  { offsetDays: -14, days: 14 },
  { offsetDays: 0, days: 14 },
] as const;

/** 取れた候補を短く覚える（受信時の先回りが最大50通を続けて分析するため。#1632）。失敗は覚えない。 */
const TTL_MS = 5 * 60_000;
const cache = new Map<string, { at: number; calendars: CalendarChoice[] }>();

/**
 * 予定の保存先に選べるカレンダーの候補（#908・#1632）。**サーバー専用。** AIDEの読み取り道具 `list_events` だけを呼ぶ（書き込みはしない）。
 * 結果はDBに残さない（台帳の複製の正を作らない。#732）。プロセス内に5分だけ覚えるのは、カレンダーのidと名前だけ。
 * `fresh` は覚えた値を使わない。
 */
export async function eventCalendarChoices(userId: string, fresh = false): Promise<{ ok: true; calendars: CalendarChoice[] } | { ok: false }> {
  const hit = cache.get(userId);
  if (!fresh && hit && Date.now() - hit.at < TTL_MS) return { ok: true, calendars: hit.calendars };
  try {
    const server = await connectedServerFor(userId, "aide");
    if (!server) return { ok: false };
    const lists = await Promise.all(WINDOWS.map(async (range) => parseCalendarChoices(await callToolJson(server, "list_events", { ...range }))));
    const calendars = mergeCalendarChoices(lists);
    cache.set(userId, { at: Date.now(), calendars });
    return { ok: true, calendars };
  } catch (error) {
    console.error("[aide-bot] 保存先カレンダーの候補を取得できなかった", error instanceof Error ? error.message : error);
    return { ok: false };
  }
}
