import { kmoniFrameUrls, kmoniStaticUrls, parseKmoniLatest, shiftKmoniTime, type KmoniFrame, type KmoniStatic } from "@/lib/weather/kmoni-core";

/**
 * 防災科研の強震モニタ（#1664）の画像を取る。**httpでしか配信されていない**ので、ブラウザ（https）からは直接読めず、
 * Morrowのサーバーが取って `/api/weather/kmoni`（SSE）で流す。
 *
 * - 画像は取ったまま渡す（加工・保存しない。色から数値を読まない）。ログイン中のHermes profileの持ち主だけに見せる私的使用の扱い
 * - 取得は見ている接続があるときだけ。1秒に1回、全接続で共有する（接続ごとに取りに行かない）
 * - 最新の時刻は `latest.json` を15秒ごとに引き、その間は経過時間で進める（強震モニタの画面と同じ考え方）
 */

const TIMEOUT_MS = 3_000;
/** 地図・凡例は1日1回なので、1秒ごとのコマより長く待つ */
const STATIC_TIMEOUT_MS = 8_000;
const LATEST_TTL_MS = 15_000;
const STATIC_TTL_MS = 24 * 60 * 60 * 1000;
const TICK_MS = 1_000;

type Listener = (frame: KmoniFrame) => void;

const listeners = new Set<Listener>();
let timer: ReturnType<typeof setInterval> | null = null;
let latest: { time: string; fetchedAt: number } | null = null;
let lastSent: string | null = null;
let ticking = false;
let staticCache: { value: KmoniStatic; expiresAt: number } | null = null;

async function fetchImage(url: string, timeout = TIMEOUT_MS): Promise<string | null> {
  // 緊急地震速報が無いときのP波・S波の画像は302（エラー画面へ）になるので、転送は追わずに「無し」とする
  const response = await fetch(url, { signal: AbortSignal.timeout(timeout), redirect: "manual", cache: "no-store" });
  if (response.status !== 200) return null;
  if (!(response.headers.get("content-type") ?? "").startsWith("image/gif")) return null;
  return Buffer.from(await response.arrayBuffer()).toString("base64");
}

async function latestTime(): Promise<string> {
  const now = Date.now();
  if (latest && now - latest.fetchedAt < LATEST_TTL_MS) {
    return shiftKmoniTime(latest.time, Math.floor((now - latest.fetchedAt) / 1000));
  }
  const response = await fetch(kmoniStaticUrls.latest, { signal: AbortSignal.timeout(TIMEOUT_MS), cache: "no-store" });
  if (!response.ok) throw new Error(`強震モニタの時刻が ${response.status} を返しました`);
  const time = parseKmoniLatest(await response.json());
  if (!time) throw new Error("強震モニタの時刻を読めませんでした");
  latest = { time, fetchedAt: now };
  return time;
}

/** 地図と凡例（変わらないので1日持つ）。取れなければ投げる */
export async function kmoniStatic(): Promise<KmoniStatic> {
  if (staticCache && staticCache.expiresAt > Date.now()) return staticCache.value;
  const [map, scale] = await Promise.all([fetchImage(kmoniStaticUrls.map, STATIC_TIMEOUT_MS), fetchImage(kmoniStaticUrls.scale, STATIC_TIMEOUT_MS)]);
  if (!map || !scale) throw new Error("強震モニタの地図を取得できませんでした");
  staticCache = { value: { map, scale }, expiresAt: Date.now() + STATIC_TTL_MS };
  return staticCache.value;
}

async function tick() {
  if (ticking) return;
  ticking = true;
  try {
    let time = await latestTime();
    if (time === lastSent) return;
    let urls = kmoniFrameUrls(time);
    let realtime = await fetchImage(urls.realtime);
    if (!realtime) {
      // 最新の1秒がまだ置かれていないことがあるので1秒戻して取り直す
      time = shiftKmoniTime(time, -1);
      if (time === lastSent) return;
      urls = kmoniFrameUrls(time);
      realtime = await fetchImage(urls.realtime);
    }
    if (!realtime) throw new Error(`強震モニタの画像（${time}）を取得できませんでした`);
    const psWave = await fetchImage(urls.psWave).catch(() => null);
    lastSent = time;
    const frame: KmoniFrame = { ok: true, time, realtime, psWave };
    for (const listener of listeners) listener(frame);
  } catch (error) {
    // 時刻のずれ（`latest.json` の取り直しで直る）を疑って、次は時刻から引き直す
    latest = null;
    const frame: KmoniFrame = { ok: false, error: error instanceof Error ? error.message : String(error) };
    for (const listener of listeners) listener(frame);
  } finally {
    ticking = false;
  }
}

/** 画像の配信を受け取る。返した関数で外す（最後の1つが外れたら取得も止まる） */
export function subscribeKmoni(listener: Listener): () => void {
  listeners.add(listener);
  if (!timer) {
    timer = setInterval(() => void tick(), TICK_MS);
    void tick();
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && timer) {
      clearInterval(timer);
      timer = null;
      lastSent = null;
    }
  };
}
