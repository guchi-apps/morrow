/**
 * 雨雲レーダー（#654）の計算。気象庁の高解像度降水ナウキャストのタイルと地理院タイルを、現在地を中心に並べるための純粋関数。
 *
 * - **時刻の一覧もタイルもブラウザから直接取る。** どちらもキー不要で、一覧はCORSが開いている。サーバー経由にすると
 *   middlewareがタイル1枚ごとにSupabaseへ往復する（`rain-radar.tsx` の注記）
 * - 気象庁のこのURLは公開仕様ではない（気象庁サイト自身が使う経路）。形が変わると `parseTargetTimes()` が空を返し、画面は「取得できませんでした」になる
 * - 一覧の時刻はUTC。画面に出すときは `frameDate()` で読む
 */

const JMA_NOWC = "https://www.jma.go.jp/bosai/jmatile/data/nowc";
export const RADAR_PAST_TIMES_URL = `${JMA_NOWC}/targetTimes_N1.json`;
export const RADAR_FORECAST_TIMES_URL = `${JMA_NOWC}/targetTimes_N2.json`;
/** 雷ナウキャスト（#1499）。同じナウキャストの別製品で、10分刻み・約1時間先まで。 */
export const RADAR_THUNDER_TIMES_URL = `${JMA_NOWC}/targetTimes_N3.json`;
/** 降水短時間予報（#666）。ナウキャストの先（1時間より後。1時間刻みで約15時間先まで）を継ぎ足す。 */
const JMA_RASRF = "https://www.jma.go.jp/bosai/jmatile/data/rasrf";
export const RADAR_LONG_TIMES_URL = `${JMA_RASRF}/targetTimes.json`;

/** 地図のズームの範囲（#872）。初期は従来の「周辺」（約45km四方）。タイルは整数ズームで読み、間はCSSの拡大率でつなぐ。 */
export const RADAR_ZOOM_MIN = 6;
/** 約10km四方まで拡大できる（#1073）。気象庁の雨雲タイルはズーム10までなので、それより先はCSSの拡大率で補う。
 * 最小・最大のタイルズームは偶数にしておく（`splitZoom()`。#1457）。 */
export const RADAR_ZOOM_MAX = 12;
export const RADAR_TILE_ZOOM_MAX = 10;
export const RADAR_ZOOM_DEFAULT = 10;

const TILE_PX = 256;

export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return RADAR_ZOOM_DEFAULT;
  return Math.min(RADAR_ZOOM_MAX, Math.max(RADAR_ZOOM_MIN, zoom));
}

/**
 * 小数のズームを、読むタイルの整数ズームと、CSSで掛ける拡大率に分ける。
 *
 * **気象庁の雨雲タイルは偶数ズーム（4・6・8・10）にしか中身が無い**（#1457。ナウキャスト・降水短時間予報とも、
 * 奇数ズームはHTTP 200で334バイトの透明PNGを返す。2026-12-05に実測）。200なので取得失敗にもならず、
 * 奇数ズームで読むと雨雲だけが黙って消える。読むズームは一番近い偶数にし、差は拡大率（0.5〜2倍）で埋める。
 */
export function splitZoom(zoom: number): { tileZoom: number; scale: number } {
  const clamped = clampZoom(zoom);
  const even = Math.round(clamped / 2) * 2;
  const tileZoom = Math.min(RADAR_TILE_ZOOM_MAX, Math.max(RADAR_ZOOM_MIN, even));
  return { tileZoom, scale: 2 ** (clamped - tileZoom) };
}

/** 画面のpx（ドラッグした量）だけ地図を動かしたときの新しい中心。レーダーの範囲の外へは出さない。 */
export function panCenter(
  latitude: number,
  longitude: number,
  zoom: number,
  dxPx: number,
  dyPx: number,
): { latitude: number; longitude: number } {
  const world = 2 ** zoom * TILE_PX;
  const sinLat = Math.sin((latitude * Math.PI) / 180);
  const x = ((longitude + 180) / 360) * world - dxPx;
  const y = (0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI)) * world - dyPx;
  const lon = (x / world) * 360 - 180;
  const n = Math.PI - (2 * Math.PI * y) / world;
  const lat = (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
  return {
    latitude: Math.min(50, Math.max(20, lat)),
    longitude: Math.min(150, Math.max(118, lon)),
  };
}

/** 枠の横幅がおよそ何kmにあたるか（縮尺の表示用）。 */
export function viewWidthKm(latitude: number, zoom: number, widthPx: number): number {
  const metersPerPx = (156543.03392 * Math.cos((latitude * Math.PI) / 180)) / 2 ** zoom;
  return (metersPerPx * widthPx) / 1000;
}

/** 縮尺の表示用の丸め（「約45km」。10km未満は整数、以上は5kmきざみ）。 */
export function scaleLabel(km: number): string {
  if (!Number.isFinite(km) || km <= 0) return "";
  const rounded = km < 10 ? Math.max(1, Math.round(km)) : Math.round(km / 5) * 5;
  return `約${rounded}km`;
}
/** 「今」の前後に出すコマ数（5分刻みで1時間ぶん）。 */
const FRAMES_EACH_SIDE = 12;

/** `member` があれば降水短時間予報（タイルのURLに入る）。無ければナウキャスト。 */
export type RadarTime = { basetime: string; validtime: string; member?: string };
export type RadarFrame = RadarTime & { kind: "past" | "now" | "forecast" };
export type RadarTile = { x: number; y: number; left: number; top: number };

/** 一覧のJSONを読む。降水の要素を持つ行だけ採り、知らない形は捨てる。 */
export function parseTargetTimes(json: unknown): RadarTime[] {
  if (!Array.isArray(json)) return [];
  const times: RadarTime[] = [];
  for (const row of json) {
    if (typeof row !== "object" || row === null) continue;
    const { basetime, validtime, elements } = row as Record<string, unknown>;
    if (typeof basetime !== "string" || !/^\d{14}$/.test(basetime)) continue;
    if (typeof validtime !== "string" || !/^\d{14}$/.test(validtime)) continue;
    if (!Array.isArray(elements) || !elements.includes("hrpns")) continue;
    times.push({ basetime, validtime });
  }
  return times;
}

/**
 * 降水短時間予報の一覧を読む。一覧には予報以外（解析値・他の製品）も混ざるので、降水（`rasrf`）の予報
 * （`validtime` が `basetime` より後）だけを採り、同じ時刻は新しい基準時刻の行を使う。
 */
export function parseLongRangeTimes(json: unknown): RadarTime[] {
  if (!Array.isArray(json)) return [];
  const byValid = new Map<string, RadarTime>();
  for (const row of json) {
    if (typeof row !== "object" || row === null) continue;
    const { basetime, validtime, member, elements } = row as Record<string, unknown>;
    if (typeof basetime !== "string" || !/^\d{14}$/.test(basetime)) continue;
    if (typeof validtime !== "string" || !/^\d{14}$/.test(validtime) || validtime <= basetime) continue;
    if (typeof member !== "string" || !/^[a-z]+$/.test(member)) continue;
    if (!Array.isArray(elements) || !elements.includes("rasrf")) continue;
    const known = byValid.get(validtime);
    if (!known || known.basetime < basetime) byValid.set(validtime, { basetime, validtime, member });
  }
  return [...byValid.values()];
}

/** 「今」の何時間後か（四捨五入）。スライダー右端の注記に使う。 */
export function hoursAfter(from: RadarTime, to: RadarTime): number {
  return Math.round((frameDate(to.validtime).getTime() - frameDate(from.validtime).getTime()) / 3_600_000);
}

/**
 * 実況の最新を「今」として、前後1時間のコマを古い順に並べる。実況と予報は更新の時刻がずれるので、
 * 「今」より後の予報だけを採る（同じ時刻を二重に出さない）。実況が無ければ空。
 */
export function buildFrames(past: RadarTime[], forecast: RadarTime[], longRange: RadarTime[] = []): RadarFrame[] {
  const observed = [...past].sort((a, b) => a.validtime.localeCompare(b.validtime));
  const latest = observed.at(-1);
  if (!latest) return [];
  const before = observed.slice(0, -1).slice(-FRAMES_EACH_SIDE);
  const after = forecast
    .filter((time) => time.validtime > latest.validtime)
    .sort((a, b) => a.validtime.localeCompare(b.validtime))
    .slice(0, FRAMES_EACH_SIDE);
  // ナウキャストが終わった後の時刻だけを降水短時間予報で継ぎ足す（同じ時刻を二重に出さない）
  const nowcastEnd = after.at(-1)?.validtime ?? latest.validtime;
  const beyond = longRange.filter((time) => time.validtime > nowcastEnd).sort((a, b) => a.validtime.localeCompare(b.validtime));
  return [
    ...before.map((time) => ({ ...time, kind: "past" as const })),
    { ...latest, kind: "now" as const },
    ...after.map((time) => ({ ...time, kind: "forecast" as const })),
    ...beyond.map((time) => ({ ...time, kind: "forecast" as const })),
  ];
}

/** 一覧の時刻（UTCのYYYYMMDDhhmmss）をDateにする。 */
export function frameDate(validtime: string): Date {
  const part = (start: number, end: number) => Number(validtime.slice(start, end));
  return new Date(Date.UTC(part(0, 4), part(4, 6) - 1, part(6, 8), part(8, 10), part(10, 12), part(12, 14)));
}

/** 気象庁のレーダーが届く範囲。外（海外）では地図を出さず案内する。 */
export function isInRadarArea(latitude: number, longitude: number): boolean {
  return latitude >= 20 && latitude <= 50 && longitude >= 118 && longitude <= 150;
}

/** 枠（幅×高さpx）の中心に地点を置いたとき、枠に掛かるタイルと、枠の左上からの位置を返す。 */
export function tilesFor(latitude: number, longitude: number, zoom: number, width: number, height: number): RadarTile[] {
  if (width <= 0 || height <= 0) return [];
  const world = 2 ** zoom * TILE_PX;
  const sinLat = Math.sin((latitude * Math.PI) / 180);
  const centerX = ((longitude + 180) / 360) * world;
  const centerY = (0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI)) * world;
  // 端数のままだとタイルの継ぎ目に線が出るので、枠の位置を整数に揃える。
  const viewLeft = Math.round(centerX - width / 2);
  const viewTop = Math.round(centerY - height / 2);
  const tiles: RadarTile[] = [];
  for (let y = Math.floor(viewTop / TILE_PX); y <= Math.floor((viewTop + height - 1) / TILE_PX); y++) {
    for (let x = Math.floor(viewLeft / TILE_PX); x <= Math.floor((viewLeft + width - 1) / TILE_PX); x++) {
      tiles.push({ x, y, left: x * TILE_PX - viewLeft, top: y * TILE_PX - viewTop });
    }
  }
  return tiles;
}

export function rainTileUrl(frame: RadarTime, zoom: number, tile: Pick<RadarTile, "x" | "y">): string {
  if (frame.member) return `${JMA_RASRF}/${frame.basetime}/${frame.member}/${frame.validtime}/surf/rasrf/${zoom}/${tile.x}/${tile.y}.png`;
  return `${JMA_NOWC}/${frame.basetime}/none/${frame.validtime}/surf/hrpns/${zoom}/${tile.x}/${tile.y}.png`;
}

/** 取り直した一覧の中で、見ていたコマの位置を引き継ぐ。「今」を見ていた・無くなったコマなら新しい「今」へ。 */
export function carryFrameIndex(previous: RadarFrame | undefined, frames: RadarFrame[]): number {
  const nowIndex = frames.findIndex((frame) => frame.kind === "now");
  if (!previous || previous.kind === "now") return nowIndex;
  const same = frames.findIndex((frame) => frame.validtime === previous.validtime);
  return same === -1 ? nowIndex : same;
}

/** 雷ナウキャスト（#1499）の時刻一覧を読む。雷（`thns`）の要素を持つ行だけ採り、同じ時刻は新しい基準時刻の行を使う。 */
export function parseThunderTimes(json: unknown): RadarTime[] {
  if (!Array.isArray(json)) return [];
  const byValid = new Map<string, RadarTime>();
  for (const row of json) {
    if (typeof row !== "object" || row === null) continue;
    const { basetime, validtime, elements } = row as Record<string, unknown>;
    if (typeof basetime !== "string" || !/^\d{14}$/.test(basetime)) continue;
    if (typeof validtime !== "string" || !/^\d{14}$/.test(validtime)) continue;
    if (!Array.isArray(elements) || !elements.includes("thns")) continue;
    const known = byValid.get(validtime);
    if (!known || known.basetime < basetime) byValid.set(validtime, { basetime, validtime });
  }
  return [...byValid.values()].sort((a, b) => a.validtime.localeCompare(b.validtime));
}

/**
 * 雷タイルの最大ズーム。中身があるのはz8まで（2026-12-06に実測: z8は雷のあるタイルが非透明、その子のz10は全て透明）。
 * 雨雲より上のズームは、このズームで読んでCSSで拡大する。
 */
export const THUNDER_TILE_ZOOM_MAX = 8;

/** 雷のコマが雨雲のコマに当たらないとみなす差。雷は10分刻みなので、これを超えたら範囲外（予報の終わりの先）。 */
const THUNDER_MATCH_MS = 10 * 60_000;

/**
 * 雨雲のコマに対応する雷のコマ。同時刻以前でいちばん新しいものを使い、10分を超えて離れていれば（雷の予報は
 * 約1時間先まで）null。nullのときは雷を出さない（「雷なし」と見せない）。
 */
export function thunderFrameFor(frame: RadarTime, thunder: RadarTime[]): RadarTime | null {
  let best: RadarTime | null = null;
  for (const time of thunder) {
    if (time.validtime <= frame.validtime && (!best || time.validtime > best.validtime)) best = time;
  }
  if (!best) return null;
  const gap = frameDate(frame.validtime).getTime() - frameDate(best.validtime).getTime();
  return gap < THUNDER_MATCH_MS ? best : null;
}

export function thunderTileUrl(frame: RadarTime, zoom: number, tile: Pick<RadarTile, "x" | "y">): string {
  return `${JMA_NOWC}/${frame.basetime}/none/${frame.validtime}/surf/thns/${zoom}/${tile.x}/${tile.y}.png`;
}
