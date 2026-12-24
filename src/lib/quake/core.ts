import { intensityLabel, intensityRank, isIntensity, type Intensity, type Quake } from "@/lib/weather/quake-core";

/**
 * 地震の通知（#1703）の判定。通信・DBを持たない純粋な部分。
 *
 * - 予測: 緊急地震速報（Wolfx `jma_eew.json`。**非公開仕様・非公式の中継**。形は2026-12-15の実物から写した。`test/quake-alert.test.ts`）から、
 *   地点の震度を距離減衰式（司・翠川 1999の最大速度）で**自前に推定**する。推定は±1階級ずれうる
 * - 実測: 気象庁の「震源・震度情報」（`weather/quake-core.ts`）の市町村別の震度
 *
 * 推定した震度は公式の予報ではない。画面・通知にもそう書く。使うのは持ち主1人の私的な通知だけ（気象業務法の「予報業務」にしない）。
 */

type Json = Record<string, unknown>;
const record = (value: unknown): Json | null => (value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : null);

export type Eew = {
  /** 気象庁の地震ID。震度情報の `eid` と同じ */
  eventId: string;
  serial: number;
  /** 発震時刻（ミリ秒） */
  originAt: number;
  announcedAt: number;
  epicenter: string;
  latitude: number;
  longitude: number;
  magnitude: number;
  depthKm: number;
  /** 発表された最大予測震度（読めなければnull） */
  maxIntensity: Intensity | null;
  /** 訓練・取消・仮定震源要素（PLUM法など。震源が決まっていない）。予測は出さない */
  usable: boolean;
};

/** `2026/12/15 11:21:18`（日本時間）→ミリ秒。読めなければNaN */
export const jstTime = (value: unknown): number => {
  const match = typeof value === "string" ? value.match(/^(\d{4})\/(\d{2})\/(\d{2}) (\d{2}):(\d{2}):(\d{2})$/) : null;
  if (!match) return Number.NaN;
  const [, y, mo, d, h, mi, s] = match;
  return Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h) - 9, Number(mi), Number(s));
};

const intensityOfText = (value: unknown): Intensity | null => {
  if (typeof value !== "string") return null;
  const normalized = value.replace("弱", "-").replace("強", "+");
  return isIntensity(normalized) ? normalized : null;
};

/**
 * Wolfxの応答を読む。**形が違えば投げる**（呼ぶ側が「速報なし」と混ぜない）。
 * 速報が1件も無い間（前回の速報のまま）かどうかは呼ぶ側が時刻で決める。
 */
export function parseEew(json: unknown): Eew {
  const root = record(json);
  const eventId = typeof root?.EventID === "string" ? root.EventID : null;
  const originAt = jstTime(root?.OriginTime);
  const announcedAt = jstTime(root?.AnnouncedTime);
  const latitude = Number(root?.Latitude);
  const longitude = Number(root?.Longitude);
  const magnitude = Number(root?.Magnitude);
  const depthKm = Number(root?.Depth);
  const serial = Number(root?.Serial);
  if (!root || !eventId || !/^\d{14}$/.test(eventId) || Number.isNaN(originAt) || Number.isNaN(announcedAt)) throw new Error("緊急地震速報の形が想定と違います");
  if (![latitude, longitude, magnitude, depthKm, serial].every(Number.isFinite)) throw new Error("緊急地震速報の数値を読めませんでした");
  return {
    eventId,
    serial,
    originAt,
    announcedAt,
    epicenter: typeof root.Hypocenter === "string" ? root.Hypocenter : "震源は調査中",
    latitude,
    longitude,
    magnitude,
    depthKm,
    maxIntensity: intensityOfText(root.MaxIntensity),
    usable: root.isTraining !== true && root.isCancel !== true && root.isAssumption !== true,
  };
}

// ---- 推定震度 ----

const EARTH_RADIUS_KM = 6371;
const toRad = (degree: number) => (degree * Math.PI) / 180;

/** 2点間の距離（km。球面） */
export function distanceKm(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const dLat = toRad(bLat - aLat);
  const dLon = toRad(bLon - aLon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(aLat)) * Math.cos(toRad(bLat)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** 深すぎる地震は距離減衰式が当たらない（異常震域）ので予測を出さない。実測の通知に任せる */
export const MAX_PREDICT_DEPTH_KM = 150;
/** 地盤による増幅（硬い地盤→地表）。平均より大きめにして、見逃しより空振りを選ぶ */
const SITE_AMPLIFICATION = 1.7;
/** 震度1に当たる推定の下限（震度0.5。四捨五入で1） */
export const NOTIFY_THRESHOLD = 0.5;

/**
 * 地点の計測震度の推定値。司・翠川（1999）の最大速度（地殻内・Vs=600m/s）に地盤の増幅を掛け、
 * 計測震度 = 2.68 + 1.72 log10(PGV)（藤本・翠川 2006）で換算する。上限は発表された最大予測震度の上端。
 */
export function estimateInstrumentalIntensity(eew: Pick<Eew, "latitude" | "longitude" | "magnitude" | "depthKm" | "maxIntensity">, latitude: number, longitude: number): number {
  const surface = distanceKm(eew.latitude, eew.longitude, latitude, longitude);
  const hypo = Math.sqrt(surface ** 2 + eew.depthKm ** 2);
  // 大きな地震は断層が長いので、断層面までの距離は震源距離より短い
  const faultLength = 10 ** (0.5 * eew.magnitude - 1.85);
  const x = Math.max(3, hypo - faultLength / 2);
  const logPgv600 = 0.58 * eew.magnitude + 0.0038 * eew.depthKm - 1.29 - Math.log10(x + 0.0028 * 10 ** (0.5 * eew.magnitude)) - 0.002 * x;
  const pgv = 10 ** logPgv600 * SITE_AMPLIFICATION;
  const estimate = 2.68 + 1.72 * Math.log10(pgv);
  const cap = eew.maxIntensity ? UPPER_BOUND[eew.maxIntensity] : Infinity;
  return Math.min(estimate, cap);
}

const UPPER_BOUND: Record<Intensity, number> = { "1": 1.5, "2": 2.5, "3": 3.5, "4": 4.5, "5-": 5.0, "5+": 5.5, "6-": 6.0, "6+": 6.5, "7": 7 };

/** 計測震度から震度階級。震度1に届かなければnull */
export function intensityFromInstrumental(value: number): Intensity | null {
  if (!(value >= NOTIFY_THRESHOLD)) return null;
  if (value < 1.5) return "1";
  if (value < 2.5) return "2";
  if (value < 3.5) return "3";
  if (value < 4.5) return "4";
  if (value < 5.0) return "5-";
  if (value < 5.5) return "5+";
  if (value < 6.0) return "6-";
  if (value < 6.5) return "6+";
  return "7";
}

// ---- 通知の判定 ----

export type AlertPoint = {
  /** 画面・通知に出す名前（「自宅」「現在地」など） */
  label: string;
  latitude: number;
  longitude: number;
  /** 市町村コード（5桁）。実測の照合に使う。引けなければnull（実測は都道府県だけで見られない）。 */
  municipalityCode: string | null;
};

export type PointIntensity = { point: AlertPoint; intensity: Intensity };

/** 速報から、震度1以上と推定される地点（強い順）。使えない速報・深い地震は空 */
export function predictedPoints(eew: Eew, points: readonly AlertPoint[]): PointIntensity[] {
  if (!eew.usable || eew.depthKm > MAX_PREDICT_DEPTH_KM) return [];
  return points
    .flatMap((point) => {
      const intensity = intensityFromInstrumental(estimateInstrumentalIntensity(eew, point.latitude, point.longitude));
      return intensity ? [{ point, intensity }] : [];
    })
    .sort((a, b) => intensityRank(b.intensity) - intensityRank(a.intensity));
}

/** 市町村別の震度が出た地震から、震度1以上を観測した地点（強い順）。まだ市町村別が無い（震度速報だけ）ならnull */
export function observedPoints(quake: Quake, points: readonly AlertPoint[]): PointIntensity[] | null {
  if (!quake.detailed) return null;
  return points
    .flatMap((point) => {
      if (!point.municipalityCode) return [];
      const ranks = quake.cities.filter((city) => city.code.startsWith(point.municipalityCode!)).map((city) => city.intensity);
      const intensity = ranks.reduce<Intensity | null>((max, value) => (!max || intensityRank(value) > intensityRank(max) ? value : max), null);
      return intensity ? [{ point, intensity }] : [];
    })
    .sort((a, b) => intensityRank(b.intensity) - intensityRank(a.intensity));
}

/** 地点の名前を並べる（長くなりすぎないよう3つまで） */
export function placeNames(hits: readonly PointIntensity[]): string {
  const names = hits.slice(0, 3).map((hit) => hit.point.label);
  return names.join("・") + (hits.length > 3 ? `ほか${hits.length - 3}か所` : "");
}

/** 通知する前に、前回の通知より強くなった（震度4以上へ上がった）かを決める */
export const shouldRenotify = (previous: Intensity, next: Intensity): boolean => intensityRank(next) >= intensityRank("4") && intensityRank(previous) < intensityRank("4");

/** 速報・震度情報が古すぎる（取り込み直後の再起動などで、過去の地震を新着として知らせない）。発震から10分 */
export const STALE_MS = 10 * 60 * 1000;
export const isFresh = (originAt: number, now: number): boolean => now - originAt <= STALE_MS && originAt <= now + 60_000;

// ---- 文面 ----

export type AlertKind = "predicted" | "observed";

export type AlertView = {
  title: string;
  body: string;
  /** チャットのカードの見出し */
  headline: string;
};

/** 通知・カードの文面。**推定であることを必ず書く** */
export function alertText(kind: AlertKind, hits: readonly PointIntensity[], epicenter: string | null, magnitude: string | null, maxIntensity: Intensity | null): AlertView {
  const top = hits[0];
  const names = placeNames(hits);
  const source = `${epicenter ?? "震源は調査中"}${magnitude ? ` M${magnitude}` : ""}`;
  if (kind === "predicted") {
    const head = `${names}で震度${intensityLabel(top.intensity)}くらいの揺れの予測`;
    return { title: `地震：${head}`, body: `${source}（緊急地震速報からの推定。実際とずれることがあります）`, headline: `${names}で震度${intensityLabel(top.intensity)}くらい` };
  }
  const head = `${names}で震度${intensityLabel(top.intensity)}を観測`;
  return { title: `地震：${head}`, body: `気象庁の発表。${source}${maxIntensity ? `、最大震度${intensityLabel(maxIntensity)}` : ""}`, headline: `${names}で震度${intensityLabel(top.intensity)}` };
}
