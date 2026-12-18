import { allowedUserIds } from "@/lib/allowed-user-ids";
import { db } from "@/lib/db";
import { dashboardHomePlace } from "@/lib/dashboard/places";
import { isHermesProfileOwner } from "@/lib/hermes/profile-owner";
import { isPushKindEnabled } from "@/lib/push/kinds-server";
import { recordEach, recordThenSend, type Retry } from "@/lib/quake/record-core";
import { countSubscriptions, sendPushToUser } from "@/lib/push/subscriptions";
import { alertText, isFresh, observedPoints, parseEew, predictedPoints, shouldRenotify, type AlertPoint, type Eew, type PointIntensity } from "@/lib/quake/core";
import { isIntensity, type Intensity } from "@/lib/weather/quake-core";
import { municipalityOf } from "@/lib/weather/geocode";
import { recentQuakes } from "@/lib/weather/quakes";

/**
 * 地震の通知（#1703）。**サーバー専用。** 判定は純粋な `core.ts`。
 *
 * - 取得: 緊急地震速報（Wolfx。3秒おき）と気象庁の震度情報（30秒おき）を常駐のループで取る（`src/instrumentation.ts`）。
 *   起動は本番で `QUAKE_ALERT_ENABLED=1` のときだけ。開発では同じ設定でも**プッシュは送らない**（開発DBの利用者へ実通知が飛ばないように）
 * - 相手は **Hermes profileの持ち主1人**（予測は公式の予報ではなく、私的な通知に限る。気象業務法）。許可（#513）・通知の種類のオン・オフ・端末の有無も確かめる
 * - 同じ地震は種類ごとに1回（`QuakeAlert` の一意制約）。予測が震度4以上へ上がった回だけ送り直す
 * - 寝ている間も保留しない（`urgent`）。有効期限は10分（遅れて届いても意味が無い）
 */

const EEW_URL = process.env.QUAKE_EEW_URL || "https://api.wolfx.jp/jma_eew.json";
const EEW_INTERVAL_MS = 3_000;
const LIST_INTERVAL_MS = 30_000;
const FETCH_TIMEOUT_MS = 3_000;
const PUSH_TTL_SECONDS = 10 * 60;
/** 震度情報の通知を出す期間（発震から）。これより古い地震は新着として知らせない */
const OBSERVED_WINDOW_MS = 60 * 60 * 1000;
/** 画面の「揺れそうです」の帯を出す期間（速報の発表から） */
export const EEW_BANNER_MS = 3 * 60 * 1000;
export const QUAKE_PUSH_KIND = "quake" as const;

type State = {
  started: boolean;
  /** 最後に取れた速報（古いものも含む。画面は鮮度を見る） */
  latest: Eew | null;
  /** 速報の取得が続けて失敗している回数（0＝直近は取れている） */
  eewFailures: number;
  lastEewOkAt: number | null;
  listFailures: number;
  seen: Set<string>;
  /** 控えを書き始めて、プッシュの送信を終えていない通知の鍵と再試行の状態（#1713・#1721） */
  unsent: Map<string, Retry>;
};

const globalState = globalThis as unknown as { __quakeState?: State };
const state = (): State => (globalState.__quakeState ??= { started: false, latest: null, eewFailures: 0, lastEewOkAt: null, listFailures: 0, seen: new Set(), unsent: new Map() });

/** 画面用: 取得の状態と、鮮度のある速報 */
export function quakeSourceStatus(now = Date.now()): { enabled: boolean; eewOk: boolean; eew: Eew | null } {
  const s = state();
  const eew = s.latest && s.latest.usable && now - s.latest.announcedAt <= EEW_BANNER_MS ? s.latest : null;
  return { enabled: s.started, eewOk: s.started && s.eewFailures < 3, eew };
}

/** 通知の相手（Hermes profileの持ち主）。許可・種類のオン・オフ・端末が揃わなければnull */
export async function quakeRecipient(): Promise<string | null> {
  const email = process.env.HERMES_PROFILE_OWNER_EMAIL?.trim();
  if (!email) return null;
  const user = await db.user.findUnique({ where: { email }, select: { id: true, email: true } });
  if (!user || !isHermesProfileOwner(user)) return null;
  if ((await allowedUserIds([user.id])).length === 0) return null;
  if (!(await isPushKindEnabled(user.id, QUAKE_PUSH_KIND))) return null;
  if ((await countSubscriptions(user.id)) === 0) return null;
  return user.id;
}

const CURRENT_VALID_MS = 24 * 60 * 60 * 1000;

/** 通知する地点（自宅・選んだ登録地点・24時間以内の最後の現在地）。市町村が引けなかった地点は実測の照合だけ外れる */
export async function alertPoints(userId: string, now = Date.now()): Promise<AlertPoint[]> {
  const [setting, places] = await Promise.all([db.quakeSetting.findUnique({ where: { userId } }), db.weatherPlace.findMany({ where: { userId, quakeNotify: true }, orderBy: { createdAt: "asc" } })]);
  const points: AlertPoint[] = [];
  const codeOf = async (latitude: number, longitude: number) => (await municipalityOf({ latitude, longitude }).catch(() => null))?.code ?? null;

  if (setting?.notifyHome ?? true) {
    const home = await dashboardHomePlace(userId, new Date(now)).catch(() => null);
    if (home) points.push({ label: "自宅", latitude: home.latitude, longitude: home.longitude, municipalityCode: await codeOf(home.latitude, home.longitude) });
  }
  for (const place of places) points.push({ label: place.name, latitude: place.latitude, longitude: place.longitude, municipalityCode: await codeOf(place.latitude, place.longitude) });
  if ((setting?.notifyCurrent ?? true) && setting?.currentLatitude != null && setting.currentLongitude != null && setting.currentAt && now - setting.currentAt.getTime() <= CURRENT_VALID_MS) {
    points.push({ label: "現在地", latitude: setting.currentLatitude, longitude: setting.currentLongitude, municipalityCode: setting.currentMunicipalityCode });
  }
  return points;
}

/** 実際にプッシュを送るのは本番だけ（カードは開発でも残す） */
const canPush = () => process.env.NODE_ENV === "production";

type Meta = { eventId: string; occurredAt: number; epicenter: string | null; magnitude: string | null; maxIntensity: Intensity | null };

/** 通知の控え（チャットのカード）を作り、プッシュを送る。控えの一意制約で、同じ地震・種類は1回 */
async function record(userId: string, kind: "predicted" | "observed", hits: PointIntensity[], meta: Meta): Promise<"done" | "waiting"> {
  const view = alertText(kind, hits, meta.epicenter, meta.magnitude, meta.maxIntensity);
  const data = {
    placeLabel: hits
      .slice(0, 3)
      .map((hit) => hit.point.label)
      .join("・")
      .slice(0, 120),
    intensity: hits[0].intensity,
    epicenter: meta.epicenter?.slice(0, 40) ?? null,
    magnitude: meta.magnitude?.slice(0, 8) ?? null,
    occurredAt: new Date(meta.occurredAt),
  };
  return recordThenSend({
    key: `${userId}:${meta.eventId}:${kind}`,
    unsent: state().unsent,
    store: {
      find: () => db.quakeAlert.findUnique({ where: { userId_eventId_kind: { userId, eventId: meta.eventId, kind } } }),
      create: () => db.quakeAlert.create({ data: { userId, eventId: meta.eventId, kind, ...data } }),
      // 送信の再試行だけの回は、秘書へ伝達済みのカードを未伝達へ戻さない（#1717）
      update: (existing, renew) => db.quakeAlert.update({ where: { id: existing.id }, data: renew ? { ...data, createdAt: new Date(), reportedAt: null } : data }),
      isDuplicate: (error) => typeof error === "object" && error !== null && (error as { code?: unknown }).code === "P2002",
    },
    // 推定が震度4以上へ上がった回だけ、控えを更新して送り直す
    shouldResend: (existing) => kind === "predicted" && isIntensity(existing.intensity) && shouldRenotify(existing.intensity, hits[0].intensity),
    send: async () => {
      if (!canPush()) return;
      await sendPushToUser(userId, { title: view.title, body: view.body, url: "/quake", tag: `quake-${meta.eventId}-${kind}` }, { kind: QUAKE_PUSH_KIND, urgent: true, ttlSeconds: PUSH_TTL_SECONDS, throwOnTotalFailure: true });
    },
    onGiveUp: () => console.warn(`[quake] プッシュを届けられないため再試行を打ち切ります（${meta.eventId}・${kind}）`),
  });
}

/** 緊急地震速報1件の処理。予測が震度1以上の地点があれば通知する。再試行の待ち時間中は `waiting` */
export async function handleEew(eew: Eew, now = Date.now()): Promise<"done" | "waiting"> {
  if (!isFresh(eew.originAt, now) || !eew.usable) return "done";
  const userId = await quakeRecipient();
  if (!userId) return "done";
  const hits = predictedPoints(eew, await alertPoints(userId, now));
  if (hits.length === 0) return "done";
  return record(userId, "predicted", hits, { eventId: eew.eventId, occurredAt: eew.originAt, epicenter: eew.epicenter, magnitude: String(eew.magnitude), maxIntensity: eew.maxIntensity });
}

/** 気象庁の震度情報の処理。市町村別の震度が出た地震で、地点が震度1以上なら通知する。予測したのに観測されなければ控えだけ残す。再試行の待ち時間中の地震があれば `waiting` */
export async function handleQuakeList(now = Date.now()): Promise<"done" | "waiting"> {
  const userId = await quakeRecipient();
  if (!userId) return "done";
  const quakes = (await recentQuakes()).filter((quake) => quake.occurredAt >= now - OBSERVED_WINDOW_MS && quake.detailed);
  if (quakes.length === 0) return "done";
  const points = await alertPoints(userId, now);
  if (points.length === 0) return "done";
  const predicted = new Set((await db.quakeAlert.findMany({ where: { userId, kind: "predicted", eventId: { in: quakes.map((quake) => quake.eid) } }, select: { eventId: true } })).map((row) => row.eventId));
  // 1件の失敗で残りの地震を止めない。失敗は最後に投げて、次の回に再試行する
  return recordEach(quakes, async (quake) => {
    const hits = observedPoints(quake, points);
    const meta: Meta = { eventId: quake.eid, occurredAt: quake.occurredAt, epicenter: quake.epicenter, magnitude: quake.magnitude, maxIntensity: quake.maxIntensity };
    if (hits && hits.length > 0) return record(userId, "observed", hits, meta);
    if (hits && predicted.has(quake.eid)) await recordNone(userId, meta);
    return "done";
  });
}

/** 推定したが観測されなかった地震の控え（カードだけ。プッシュはしない） */
async function recordNone(userId: string, meta: Meta): Promise<void> {
  await db.quakeAlert
    .create({ data: { userId, eventId: meta.eventId, kind: "none", placeLabel: "", intensity: "", epicenter: meta.epicenter?.slice(0, 40) ?? null, magnitude: meta.magnitude?.slice(0, 8) ?? null, occurredAt: new Date(meta.occurredAt) } })
    .catch(() => {});
}

async function pollEew(): Promise<void> {
  const s = state();
  try {
    const response = await fetch(EEW_URL, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), cache: "no-store" });
    if (!response.ok) throw new Error(`速報の取得元が ${response.status} を返しました`);
    const eew = parseEew(await response.json());
    if (s.eewFailures >= 3) console.warn("[quake] 緊急地震速報の取得が回復しました");
    s.eewFailures = 0;
    s.lastEewOkAt = Date.now();
    s.latest = eew;
    const key = `${eew.eventId}:${eew.serial}`;
    if (s.seen.has(key)) return;
    s.seen.add(key);
    if (s.seen.size > 200) s.seen.delete(s.seen.values().next().value as string);
    // 通知処理の失敗は取得の失敗に数えず、同じ速報を次回に再試行できるよう処理済みから外す（#1709）
    try {
      // 再試行の待ち時間中は処理済みにせず、次の回にもう一度渡す（後続の報が無くても再試行する）
      if ((await handleEew(eew)) === "waiting") s.seen.delete(key);
    } catch (error) {
      s.seen.delete(key);
      console.warn("[quake] 緊急地震速報の通知処理に失敗しました（次回に再試行します）", error instanceof Error ? error.message : error);
    }
    return;
  } catch (error) {
    s.eewFailures += 1;
    // 続けて失敗しても毎回は出さない（3回目と、そのあと30回ごと）
    if (s.eewFailures === 3 || s.eewFailures % 30 === 0) console.warn(`[quake] 緊急地震速報を取得できません（${s.eewFailures}回続けて）`, error instanceof Error ? error.message : error);
  }
}

async function pollList(): Promise<void> {
  const s = state();
  try {
    // 再試行の待ち時間中の回は成功ではないので、連続失敗の数を戻さない（#1725）
    if ((await handleQuakeList()) === "done") s.listFailures = 0;
  } catch (error) {
    s.listFailures += 1;
    if (s.listFailures === 3 || s.listFailures % 20 === 0) console.warn(`[quake] 震度情報の確認に失敗しました（${s.listFailures}回続けて）`, error instanceof Error ? error.message : error);
  }
}

/** 常駐の取得ループを始める（`instrumentation.ts` から1回だけ）。重なって走らないよう、前回が終わってから次を予約する */
export function startQuakeLoop(): void {
  const s = state();
  if (s.started) return;
  s.started = true;
  const loop = (run: () => Promise<void>, interval: number) => {
    const tick = async () => {
      try {
        await run();
      } finally {
        setTimeout(() => void tick(), interval).unref();
      }
    };
    setTimeout(() => void tick(), interval).unref();
  };
  loop(pollEew, EEW_INTERVAL_MS);
  loop(pollList, LIST_INTERVAL_MS);
  console.log(`[quake] 地震の取得を始めました（プッシュ送信: ${canPush() ? "あり" : "なし（本番以外）"}）`);
}
