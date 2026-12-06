/**
 * 気象庁の注意報・警報・特別警報（#1464）の読み取り。通信を持たない純粋な部分。
 *
 * データは2026年5月からの区分（`bosai/warning/data/r8/<府県予報区>.json`。公開仕様ではない）。コードと名称の対応は
 * 気象庁の警報の画面（`bosai/warning/`）が持つ表の写しで、2026-12-05に確認した。氾濫（河川）は別ファイル
 * （`bosai/flood/data/r8/flood_xml.json`）でコードの体系も別。**確認した日は発表が0件で、行の形は画面のコードから読んだもの。**
 */

export type WarningLevel = 2 | 3 | 4 | 5;
export type ActiveWarning = { name: string; level: WarningLevel; partial: string | null };
export type WarningArea = { code: string; suffix: string };
/** `name` は区域の単位の市町村名（政令指定都市の区なら市の名前） */
export type MunicipalArea = { name: string; officeCode: string; areas: WarningArea[] };
export type Municipality = { code: string; name: string };

type Kind = { label: string; level: WarningLevel };

/** 大雨・土砂災害・高潮・氾濫は「レベルN」を付ける区分 */
const leveled = (element: string, level: WarningLevel): Kind => ({
  label: `レベル${level} ${element}${{ 2: "注意報", 3: "警報", 4: "危険警報", 5: "特別警報" }[level]}`,
  level,
});
const plain = (label: string, level: WarningLevel): Kind => ({ label, level });

const WEATHER_KINDS: Record<string, Kind> = {
  "33": leveled("大雨", 5), "43": leveled("大雨", 4), "03": leveled("大雨", 3), "10": leveled("大雨", 2),
  "39": leveled("土砂災害", 5), "49": leveled("土砂災害", 4), "09": leveled("土砂災害", 3), "29": leveled("土砂災害", 2),
  "38": leveled("高潮", 5), "48": leveled("高潮", 4), "08": leveled("高潮", 3), "19": leveled("高潮", 2),
  "35": plain("暴風特別警報", 5), "05": plain("暴風警報", 3), "15": plain("強風注意報", 2),
  "32": plain("暴風雪特別警報", 5), "02": plain("暴風雪警報", 3), "13": plain("風雪注意報", 2),
  "36": plain("大雪特別警報", 5), "06": plain("大雪警報", 3), "12": plain("大雪注意報", 2),
  "37": plain("波浪特別警報", 5), "07": plain("波浪警報", 3), "16": plain("波浪注意報", 2),
  "14": plain("雷注意報", 2), "17": plain("融雪注意報", 2), "20": plain("濃霧注意報", 2), "21": plain("乾燥注意報", 2),
  "22": plain("なだれ注意報", 2), "23": plain("低温注意報", 2), "24": plain("霜注意報", 2),
  "25": plain("着氷注意報", 2), "26": plain("着雪注意報", 2),
};

const FLOOD_KINDS: Record<string, Kind> = {
  "53": leveled("氾濫", 5), "51": leveled("氾濫", 5), "41": leveled("氾濫", 4), "40": leveled("氾濫", 4),
  "31": leveled("氾濫", 3), "30": leveled("氾濫", 3), "22": leveled("氾濫", 2), "21": leveled("氾濫", 2), "20": leveled("氾濫", 2),
};

type Json = Record<string, unknown>;
const record = (value: unknown): Json | null => (value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : null);
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const text = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);

/**
 * 市町村（逆ジオコーダの5桁コードと名前）を、気象庁の市町村等の区域（`area.json` の `class20s`）と府県予報区へ当てる。
 * 区域のコードは「市町村コード＋2桁」で、市内が分かれる市町村は複数になる。政令指定都市の区は区域が市の単位なので名前で当てる。
 * 当たらない・`area.json` の形が違えば null。
 */
export function findMunicipalArea(areaJson: unknown, municipality: Municipality): MunicipalArea | null {
  const root = record(areaJson);
  const class20s = record(root?.class20s);
  if (!class20s) return null;
  const entries = Object.entries(class20s).map(([code, value]) => ({ code, name: text(record(value)?.name) ?? "", parent: text(record(value)?.parent) }));

  let name = municipality.name;
  let found = entries.filter((entry) => entry.code.startsWith(municipality.code));
  if (found.length === 0) {
    const city = /^(.+?市).+区$/.exec(municipality.name)?.[1];
    if (!city) return null;
    name = city;
    found = entries.filter((entry) => entry.code.startsWith(municipality.code.slice(0, 2)) && entry.name.startsWith(city));
  }

  const class15 = found[0]?.parent;
  const class10 = class15 ? text(record(record(root?.class15s)?.[class15])?.parent) : null;
  const officeCode = class10 ? text(record(record(root?.class10s)?.[class10])?.parent) : null;
  if (!officeCode || !/^\d{6}$/.test(officeCode)) return null;

  const suffixOf = (areaName: string) => (areaName.startsWith(name) ? areaName.slice(name.length) : areaName).replace(/^（(.*)）$/, "$1");
  return { name, officeCode, areas: found.map((entry) => ({ code: entry.code, suffix: found.length > 1 ? suffixOf(entry.name) : "" })) };
}

type Hit = { kind: Kind; areaCode: string; at: string | null };

/** 発表中の行をまとめる。同じ名称は1つにし、市内の一部の区域だけならその区域名を添える。重い順 */
function collect(hits: Hit[], areas: WarningArea[]): { warnings: ActiveWarning[]; reportedAt: string | null } {
  const byLabel = new Map<string, { kind: Kind; codes: Set<string> }>();
  for (const hit of hits) {
    const entry = byLabel.get(hit.kind.label) ?? { kind: hit.kind, codes: new Set<string>() };
    entry.codes.add(hit.areaCode);
    byLabel.set(hit.kind.label, entry);
  }
  const warnings = [...byLabel.values()].map(({ kind, codes }): ActiveWarning => {
    let partial: string | null = null;
    if (codes.size < areas.length) {
      const suffixes = areas.filter((area) => codes.has(area.code)).map((area) => area.suffix);
      partial = suffixes.every(Boolean) ? suffixes.join("・") : "一部";
    }
    return { name: kind.label, level: kind.level, partial };
  });
  const times = hits.map((hit) => hit.at).filter((at): at is string => at !== null && !Number.isNaN(Date.parse(at)));
  return {
    warnings: warnings.sort((a, b) => b.level - a.level),
    reportedAt: times.sort((a, b) => Date.parse(b) - Date.parse(a))[0] ?? null,
  };
}

/** 全国分のファイルがこれより長く書き換わらなければ、配信が止まった（別の場所へ移った）とみなす */
const FEED_STALE_MS = 24 * 60 * 60 * 1000;

/**
 * 全国分の警報ファイルの `Last-Modified` から、配信が止まっていないかを見る。旧 `data/warning/` は2026年5月に更新が止まった後も
 * 200を返し続けた。府県予報区ごとのファイルは10日以上変わらないことがあるので、判定には数分おきに変わる全国分を使う。
 * 時刻が無い・読めないときも「確かめられない」側へ倒す。
 */
export function isFeedStale(lastModified: string | null, now: number): boolean {
  const at = lastModified ? Date.parse(lastModified) : Number.NaN;
  return !(now - at <= FEED_STALE_MS);
}

/**
 * 府県予報区の警報JSON（報ごとの配列）から、対象の区域の発表中の行を取り出す。
 * **対象の区域がどの報にも無い・形が違うときは投げる**（「発表なし」と混ぜない）。
 */
export function weatherHits(json: unknown, areas: WarningArea[]): Hit[] {
  if (!Array.isArray(json)) throw new Error("警報の形が想定と違います");
  const codes = new Set(areas.map((area) => area.code));
  const hits: Hit[] = [];
  let seen = false;
  for (const report of json) {
    const at = text(record(report)?.reportDatetime);
    for (const item of list(record(record(report)?.warning)?.class20Items)) {
      const areaCode = text(record(item)?.areaCode);
      if (!areaCode || !codes.has(areaCode)) continue;
      seen = true;
      const kinds = record(item)?.kinds;
      if (!Array.isArray(kinds)) throw new Error("警報の形が想定と違います");
      for (const value of kinds) {
        const code = text(record(value)?.code);
        const status = text(record(value)?.status);
        // コードの無い行は「発表警報・注意報はなし」だけ。それ以外は項目名の変更などとして扱う
        if (!code && !status?.endsWith("なし")) throw new Error("警報の形が想定と違います");
        if (!code || status === "解除") continue;
        // 知らないコードも黙って落とさない
        hits.push({ kind: WEATHER_KINDS[code] ?? plain(`名称不明の警報・注意報（${code}）`, 2), areaCode, at });
      }
    }
  }
  if (!seen) throw new Error("警報に対象の区域がありません");
  return hits;
}

/** 氾濫の情報から、対象の区域の発表中の行を取り出す。形が違うときは投げる */
export function floodHits(json: unknown, areas: WarningArea[]): Hit[] {
  if (!Array.isArray(json)) throw new Error("氾濫情報の形が想定と違います");
  const hits: Hit[] = [];
  for (const row of json) {
    const item = record(record(row)?.item);
    const code = text(item?.code);
    const class20Codes = record(row)?.class20Codes;
    if (!code || !Array.isArray(class20Codes)) throw new Error("氾濫情報の形が想定と違います");
    if (item?.status === "解除") continue;
    const kind = FLOOD_KINDS[code] ?? plain(`名称不明の氾濫情報（${code}）`, 2);
    for (const area of areas) {
      if (class20Codes.includes(area.code)) hits.push({ kind, areaCode: area.code, at: text(record(row)?.reportDatetime) });
    }
  }
  return hits;
}

/** 気象の警報と氾濫（取れなければ null）をまとめる */
export function activeWarnings(weather: unknown, flood: unknown | null, areas: WarningArea[]) {
  const hits = weatherHits(weather, areas);
  let floodFailed = flood === null;
  if (flood !== null) {
    try {
      hits.push(...floodHits(flood, areas));
    } catch {
      floodFailed = true;
    }
  }
  return { ...collect(hits, areas), floodFailed };
}
