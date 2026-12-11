import { cached, scheduleSource } from "@/lib/dashboard/aide";
import { parseSchedule } from "@/lib/dashboard/parse";
import { jstDayKey } from "@/lib/day-key";
import { dashboardHomePlace } from "@/lib/dashboard/places";
import { buildGreeting, type Greeting, type GreetingRain, type GreetingSchedule, type GreetingTasks } from "@/lib/hermes/greeting-core";
import { listProposals } from "@/lib/hermes/proposals";
import type { MailUser } from "@/lib/mail/aide-client";
import { isOpenProposal } from "@/lib/pending/pending-core";
import { countPendingMails } from "@/lib/pending/mail-actions";
import { loadTodayTasks } from "@/lib/pending/pending";
import { municipalityAt } from "@/lib/weather/geocode";
import { forecastAt } from "@/lib/weather/open-meteo";
import type { Coordinates } from "@/lib/weather/rain-check";
import { jstNow, rainOutlook } from "@/lib/widget/weather-core";

/**
 * チャットを開いたときの秘書の声かけ（#1546）の取得。**サーバー専用。**
 *
 * 予定（`scheduleSource()` の5分キャッシュ）・今日やるタスク（確認待ちの画面と同じ判定）・雨の見通し（ウィジェットと同じ判定）・
 * 対応待ちの件数を並行に取り、**それぞれ5秒で打ち切る**（打ち切った項目は「取得できませんでした」）。
 * 位置は受け取った時点で丸め済み（`parseChatLocation()`）で、保存もログ出力もしない。無ければ自宅。
 */

const FETCH_TIMEOUT_MS = 5_000;

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(null);
      },
    );
  });
}

async function schedule(userId: string, now: Date): Promise<GreetingSchedule> {
  const source = await scheduleSource(userId, now);
  if (source.status === "unconnected") return { status: "unconnected" };
  if (source.status === "failed") return { status: "failed" };
  const view = parseSchedule(source.json);
  if (view.status === "ok") return { status: "ok", items: view.items, partial: view.partial };
  // DaySpanが未設定（`not_configured`）は未接続と同じく行を出さない
  return view.status === "not_configured" ? { status: "unconnected" } : { status: "failed" };
}

/**
 * 今日やるタスク。開くたびにAIDEへ `list_tasks`（3通り＋続き）を引かないよう、予定と同じ5分の控え（`cached()`）に置く。
 * 確認待ちの画面で完了したら `forget()`（`pending.ts`）が捨てる。
 */
function tasks(userId: string, now: Date): Promise<GreetingTasks> {
  return cached(`greeting-tasks:${userId}:${jstDayKey(now)}`, async (): Promise<GreetingTasks> => {
    // 失敗は `cached()` が1分だけ覚える。未接続は覚えない
    const view = await loadTodayTasks(userId, now);
    if (view.status !== "ok") return view;
    return { status: "ok", count: view.tasks.length, first: view.tasks[0]?.title ?? null };
  });
}

async function rain(userId: string, now: Date, here: Coordinates | null): Promise<GreetingRain> {
  try {
    let point: Coordinates;
    let place: string;
    if (here) {
      point = here;
      place = `現在地（${(await municipalityAt(here).catch(() => null)) ?? "市町村不明"}）`;
    } else {
      const home = await dashboardHomePlace(userId, now);
      if (!home) return { status: "none" };
      point = home;
      place = home.name;
    }
    const { date, hour } = jstNow(now.getTime());
    const outlook = rainOutlook(await forecastAt(point), `${date}T${String(hour).padStart(2, "0")}:00`);
    return outlook ? { status: "ok", ...outlook, place } : { status: "failed" };
  } catch (error) {
    console.warn("[aide-bot] 声かけの天気を取得できなかった", error instanceof Error ? error.message : error);
    return { status: "failed" };
  }
}

async function openProposals(userId: string): Promise<number> {
  return (await listProposals(userId)).filter((p) => isOpenProposal(p.status)).length;
}

export async function greetingFor(user: MailUser, here: Coordinates | null, now = new Date()): Promise<Greeting> {
  const [scheduleView, tasksView, rainView, mails, proposals] = await Promise.all([
    withTimeout(schedule(user.id, now), FETCH_TIMEOUT_MS),
    withTimeout(tasks(user.id, now), FETCH_TIMEOUT_MS),
    withTimeout(rain(user.id, now, here), FETCH_TIMEOUT_MS),
    withTimeout(countPendingMails(user, now), FETCH_TIMEOUT_MS),
    withTimeout(openProposals(user.id), FETCH_TIMEOUT_MS),
  ]);
  const { hour } = jstNow(now.getTime());
  const minute = new Date(now.getTime() + 9 * 60 * 60 * 1000).getUTCMinutes();
  return buildGreeting({
    hour,
    clock: `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`,
    schedule: scheduleView ?? { status: "failed" },
    tasks: tasksView ?? { status: "failed" },
    rain: rainView ?? { status: "failed" },
    mails,
    proposals,
  });
}
