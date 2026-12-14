/**
 * 強震モニタ（防災科研。#1664）のURLと時刻の扱い。通信を持たない純粋な部分。
 *
 * 配信は `http://www.kmoni.bosai.go.jp` だけ（https は応答しない。2026-12-14確認）。パスは強震モニタの画面のスクリプト
 * （`EqMonitorCfg.js`・`MapCtrl.js`）が組み立てる形の写しで、**公開仕様ではない**。
 *
 * - 最新の時刻: `/webservice/server/pros/latest.json` の `latest_time`（`2026/12/14 23:03:37`。日本時間）
 * - リアルタイム震度（地表）: `/data/map_img/RealTimeImg/jma_s/<日付>/<時刻>.jma_s.gif`（352×400の透過GIF。先の時刻は404）
 * - P波・S波の円: `/data/map_img/PSWaveImg/eew/<日付>/<時刻>.eew.gif`（緊急地震速報が無いときは302）
 * - 地図: `/data/map_img/CommonImg/base_map_w.gif`（352×400）、凡例: `/data/map_img/ScaleImg/nied_jma_s_w_scale.gif`（55×301）
 */

export const KMONI_ORIGIN = "http://www.kmoni.bosai.go.jp";
/** 利用者に見せる強震モニタと利用条件のページ */
export const KMONI_PAGE = `${KMONI_ORIGIN}/`;
export const KMONI_TERMS_PAGE = "https://www.kyoshin.bosai.go.jp/ja/about_kmoni/";

export const kmoniStaticUrls = {
  latest: `${KMONI_ORIGIN}/webservice/server/pros/latest.json`,
  map: `${KMONI_ORIGIN}/data/map_img/CommonImg/base_map_w.gif`,
  scale: `${KMONI_ORIGIN}/data/map_img/ScaleImg/nied_jma_s_w_scale.gif`,
};

/** 画像のGIFはbase64。サーバーからブラウザへ流す1コマ */
export type KmoniFrame = { ok: true; time: string; realtime: string; psWave: string | null } | { ok: false; error: string };
export type KmoniStatic = { map: string; scale: string };

const TIME_PATTERN = /^\d{14}$/;

/** `latest.json` の時刻を `YYYYMMDDHHmmss` へ。読めなければnull */
export function parseKmoniLatest(json: unknown): string | null {
  const value = json && typeof json === "object" ? (json as Record<string, unknown>).latest_time : null;
  const match = typeof value === "string" ? value.match(/^(\d{4})\/(\d{2})\/(\d{2}) (\d{2}):(\d{2}):(\d{2})$/) : null;
  return match ? match.slice(1).join("") : null;
}

/** `YYYYMMDDHHmmss`（日本時間）を秒だけずらす。日付・月をまたいでも正しく繰り上がる */
export function shiftKmoniTime(time: string, seconds: number): string {
  if (!TIME_PATTERN.test(time)) throw new Error(`強震モニタの時刻の形が違います: ${time}`);
  const [y, mo, d, h, mi, s] = [0, 4, 6, 8, 10, 12].map((start, i) => Number(time.slice(start, i === 0 ? 4 : start + 2)));
  // 日本時間をUTCの時刻として扱って足し引きし、同じ扱いで書き戻す（夏時間が無いのでずれない）
  const at = new Date(Date.UTC(y, mo - 1, d, h, mi, s + seconds));
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${at.getUTCFullYear()}${pad(at.getUTCMonth() + 1)}${pad(at.getUTCDate())}${pad(at.getUTCHours())}${pad(at.getUTCMinutes())}${pad(at.getUTCSeconds())}`;
}

/** 1コマぶんの画像のURL */
export function kmoniFrameUrls(time: string): { realtime: string; psWave: string } {
  if (!TIME_PATTERN.test(time)) throw new Error(`強震モニタの時刻の形が違います: ${time}`);
  const day = time.slice(0, 8);
  return {
    realtime: `${KMONI_ORIGIN}/data/map_img/RealTimeImg/jma_s/${day}/${time}.jma_s.gif`,
    psWave: `${KMONI_ORIGIN}/data/map_img/PSWaveImg/eew/${day}/${time}.eew.gif`,
  };
}

/** 画面に出す時刻（`23:06:39`） */
export const kmoniTimeLabel = (time: string): string => `${time.slice(8, 10)}:${time.slice(10, 12)}:${time.slice(12, 14)}`;
