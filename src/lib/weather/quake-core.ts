/**
 * 気象庁の地震情報・津波情報（#1664）の読み取り。通信を持たない純粋な部分。
 *
 * データは `bosai/quake/data/list.json`（直近の地震の報の一覧）と `bosai/tsunami/data/list.json`・その詳細（`VTSE41`）。
 * どちらも**公開仕様ではない**JSONで、形は2026-12-14の実物から写した（`test/weather-quakes.test.ts`）。
 *
 * - 同じ地震（`eid`）の報が別の行で並ぶ（震度速報 → 震源に関する情報 → 震源・震度情報 …）。市町村ごとの震度
 *   （`int[].city[]`）が入るのは「震源・震度情報」だけで、発生直後の「震度速報」は都道府県と震度だけ（`city: []`）
 * - 市町村の区域コードは7桁で「市町村コード（5桁）＋2桁」。政令指定都市は区のコード（札幌市北区 `0110200`）
 * - 津波の一覧は期限切れの予報も「発表」のまま残すので、発表中かは詳細の `Head.ValidDateTime` と区分で決める
 */

type Json = Record<string, unknown>;
const record = (value: unknown): Json | null => (value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : null);
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const text = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);

/** 震度の並び（気象庁のコード）。`5-` は5弱、`5+` は5強 */
const INTENSITIES = ["1", "2", "3", "4", "5-", "5+", "6-", "6+", "7"] as const;
export type Intensity = (typeof INTENSITIES)[number];

export const isIntensity = (value: unknown): value is Intensity => typeof value === "string" && (INTENSITIES as readonly string[]).includes(value);
export const intensityRank = (value: Intensity): number => INTENSITIES.indexOf(value) + 1;
export const intensityLabel = (value: Intensity): string => value.replace("-", "弱").replace("+", "強");
const maxIntensity = (values: (Intensity | null)[]): Intensity | null =>
  values.reduce<Intensity | null>((max, value) => (value && (!max || intensityRank(value) > intensityRank(max)) ? value : max), null);

/** 全国の「大きな地震」に入れる最大震度（5弱以上） */
export const MAJOR_INTENSITY: Intensity = "5-";
/** 地点の揺れ・全国の大きな地震を見る期間 */
export const QUAKE_WINDOW_MS = 24 * 60 * 60 * 1000;
/** 地点の揺れの最大件数 */
export const LOCAL_QUAKE_LIMIT = 5;

const QUAKE_TITLES = new Set(["震度速報", "震源に関する情報", "震源・震度情報"]);

type Row = {
  eid: string;
  title: string;
  reportedAt: number;
  occurredAt: number;
  epicenter: string | null;
  magnitude: string | null;
  depthKm: number | null;
  maxIntensity: Intensity | null;
  prefectures: { code: string; maxIntensity: Intensity | null }[];
  cities: { code: string; intensity: Intensity }[];
};

/** `cod`（`+32.5+130.6-10000/` の形。3つ目が深さのメートルで負＝地下）から深さ（km）。読めなければnull */
export function depthKmOf(cod: string | null): number | null {
  const match = cod?.match(/^[+-][\d.]+[+-][\d.]+([+-]\d+)\//);
  if (!match) return null;
  return Math.round(Math.abs(Number(match[1])) / 1000);
}

function readRow(value: unknown): Row | null {
  const row = record(value);
  if (!row) return null;
  const eid = text(row.eid);
  const title = text(row.ttl);
  const reportedAt = Date.parse(text(row.rdt) ?? "");
  const occurredAt = Date.parse(text(row.at) ?? "");
  if (!eid || !title || Number.isNaN(reportedAt) || Number.isNaN(occurredAt)) return null;
  const prefectures = list(row.int).flatMap((item) => {
    const pref = record(item);
    const code = text(pref?.code);
    return code ? [{ code, maxIntensity: isIntensity(pref?.maxi) ? pref.maxi : null, cities: list(pref?.city) }] : [];
  });
  return {
    eid,
    title,
    reportedAt,
    occurredAt,
    epicenter: text(row.anm),
    magnitude: text(row.mag),
    depthKm: depthKmOf(text(row.cod)),
    maxIntensity: isIntensity(row.maxi) ? row.maxi : null,
    prefectures: prefectures.map(({ code, maxIntensity }) => ({ code, maxIntensity })),
    cities: prefectures.flatMap((pref) =>
      pref.cities.flatMap((item) => {
        const city = record(item);
        const code = text(city?.code);
        return code && isIntensity(city?.maxi) ? [{ code, intensity: city.maxi }] : [];
      }),
    ),
  };
}

/** 1つの地震を、同じ `eid` の報をまとめたもの */
export type Quake = {
  eid: string;
  occurredAt: number;
  epicenter: string | null;
  magnitude: string | null;
  depthKm: number | null;
  maxIntensity: Intensity | null;
  /** 市町村ごとの震度が出ているか（「震源・震度情報」が出たか） */
  detailed: boolean;
  prefectures: { code: string; maxIntensity: Intensity | null }[];
  cities: { code: string; intensity: Intensity }[];
};

/**
 * `list.json` を地震ごとにまとめる。要素はあるのに1件も読めない応答は形が変わったとみなして投げる（「揺れなし」と混ぜない）。
 * 震源・震度は報ごとに更新されうるので、それぞれ値のある最新の報を使う。
 */
export function parseQuakeList(json: unknown): Quake[] {
  if (!Array.isArray(json)) throw new Error("地震情報の一覧が配列ではありません");
  const rows = json.map(readRow);
  const readable = rows.filter((row): row is Row => row !== null);
  if (json.length > 0 && readable.length === 0) throw new Error("地震情報の一覧を読めませんでした");

  const byEid = new Map<string, Row[]>();
  for (const row of readable) {
    if (!QUAKE_TITLES.has(row.title)) continue;
    byEid.set(row.eid, [...(byEid.get(row.eid) ?? []), row]);
  }
  return [...byEid.entries()].map(([eid, reports]) => {
    const newest = [...reports].sort((a, b) => b.reportedAt - a.reportedAt);
    const latest = <T>(pick: (row: Row) => T | null) => newest.map(pick).find((value) => value !== null) ?? null;
    const detailed = newest.find((row) => row.title === "震源・震度情報") ?? null;
    const preliminary = newest.find((row) => row.title === "震度速報") ?? null;
    const intensities = detailed ?? preliminary;
    return {
      eid,
      occurredAt: newest[0].occurredAt,
      epicenter: latest((row) => row.epicenter),
      magnitude: latest((row) => row.magnitude),
      depthKm: latest((row) => (row.epicenter ? row.depthKm : null)),
      maxIntensity: latest((row) => row.maxIntensity),
      detailed: detailed !== null,
      prefectures: intensities?.prefectures ?? [],
      cities: detailed?.cities ?? [],
    };
  });
}

export type LocalQuake = {
  quake: Quake;
  /** その市町村の震度。市町村ごとの震度がまだ出ていない（震度速報だけ）ときは都道府県内の最大震度 */
  intensity: Intensity;
  /** 震度速報だけで、市町村ごとの震度が未発表 */
  preliminary: boolean;
};

/**
 * 地点の市町村（5桁のコード）で揺れた地震を新しい順に。期間は `now` から24時間。
 * 震度速報しか無い地震は、地点の都道府県が含まれていれば都道府県の最大震度で載せる（発生直後に「揺れなし」と出さない）。
 */
export function localQuakes(quakes: Quake[], municipalityCode: string, now: number): LocalQuake[] {
  const prefCode = municipalityCode.slice(0, 2);
  return quakes
    .filter((quake) => quake.occurredAt >= now - QUAKE_WINDOW_MS && quake.occurredAt <= now + 60_000)
    .flatMap((quake): LocalQuake[] => {
      if (quake.detailed) {
        const intensity = maxIntensity(quake.cities.filter((city) => city.code.startsWith(municipalityCode)).map((city) => city.intensity));
        return intensity ? [{ quake, intensity, preliminary: false }] : [];
      }
      const pref = quake.prefectures.find((item) => item.code === prefCode);
      return pref?.maxIntensity ? [{ quake, intensity: pref.maxIntensity, preliminary: true }] : [];
    })
    .sort((a, b) => b.quake.occurredAt - a.quake.occurredAt)
    .slice(0, LOCAL_QUAKE_LIMIT);
}

/** 全国で24時間以内に最大震度5弱以上の地震（新しい順） */
export function majorQuakes(quakes: Quake[], now: number): Quake[] {
  return quakes
    .filter((quake) => quake.occurredAt >= now - QUAKE_WINDOW_MS && quake.maxIntensity && intensityRank(quake.maxIntensity) >= intensityRank(MAJOR_INTENSITY))
    .sort((a, b) => b.occurredAt - a.occurredAt);
}

// ---- 津波 ----

/** 津波の区分。数字が大きいほど重い */
const TSUNAMI_LEVELS: { match: RegExp; level: number; label: string }[] = [
  { match: /大津波警報/, level: 4, label: "大津波警報" },
  { match: /津波警報/, level: 3, label: "津波警報" },
  { match: /津波注意報/, level: 2, label: "津波注意報" },
  { match: /津波予報/, level: 1, label: "津波予報" },
];

export type ActiveTsunami = {
  /** いちばん重い区分（「津波警報」など） */
  label: string;
  level: number;
  /** その区分の区域名 */
  areas: string[];
  /** 区分を問わず発表中の区域の数 */
  areaCount: number;
  reportedAt: string | null;
};

/** 一覧から、警報・注意報・予報（`VTSE41`）の最新の報の詳細JSONの名前。無ければnull。形が違えば投げる */
export function latestTsunamiReport(json: unknown): string | null {
  if (!Array.isArray(json)) throw new Error("津波情報の一覧が配列ではありません");
  const reports = json
    .map(record)
    .flatMap((row) => {
      const file = text(row?.json);
      const reportedAt = Date.parse(text(row?.rdt) ?? "");
      return file && file.includes("VTSE41") && !Number.isNaN(reportedAt) ? [{ file, reportedAt }] : [];
    })
    .sort((a, b) => b.reportedAt - a.reportedAt);
  return reports[0]?.file ?? null;
}

/**
 * 詳細JSONから、いま発表中の津波の区分。`ValidDateTime` を過ぎた・取消・解除や「津波なし」だけなら null。
 * 形が違えば投げる（発表中を見落とした表示を「発表なし」と出さない）。
 */
export function activeTsunami(detail: unknown, now: number): ActiveTsunami | null {
  const root = record(detail);
  const head = record(root?.Head);
  if (!head) throw new Error("津波情報の詳細にHeadがありません");
  if (text(head.InfoType) === "取消") return null;
  const validUntil = Date.parse(text(head.ValidDateTime) ?? "");
  if (!Number.isNaN(validUntil) && validUntil <= now) return null;

  const items = list(record(record(record(root?.Body)?.Tsunami)?.Forecast)?.Item);
  const active = items.flatMap((value) => {
    const item = record(value);
    const kind = text(record(record(item?.Category)?.Kind)?.Name);
    const area = text(record(item?.Area)?.Name);
    if (!kind || !area || /解除|津波なし/.test(kind)) return [];
    const found = TSUNAMI_LEVELS.find((entry) => entry.match.test(kind));
    return found ? [{ ...found, area }] : [];
  });
  if (active.length === 0) return null;
  const top = Math.max(...active.map((entry) => entry.level));
  const heaviest = active.filter((entry) => entry.level === top);
  return {
    label: heaviest[0].label,
    level: top,
    areas: heaviest.map((entry) => entry.area),
    areaCount: active.length,
    reportedAt: text(head.ReportDateTime),
  };
}
