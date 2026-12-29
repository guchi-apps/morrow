/**
 * 雨雲レーダーの背景地図（#1068）。行政区域（国土数値情報のN03を簡素化したTopoJSON由来。`public/radar/japan-boundaries.json`）を
 * Canvasで描く。地理院タイルをやめた理由は、拡大するとぼやけ、海岸線・湖・都道府県境・市町村境を自由に描き分けられないため。
 *
 * 純粋な計算（投影・間引き・描画命令）だけを置く。DOMにもネットワークにも触れない。生成は `scripts/build-radar-boundaries.mjs`。
 */

const TILE_PX = 256;
/** この拡大より小さいと市町村境は細かすぎて塗りつぶしになるので描かない。 */
export const MUNI_MIN_ZOOM = 7.5;

export type BoundaryArc = {
  /** lon, lat の並び */
  points: Float64Array;
  minLon: number;
  maxLon: number;
  minLat: number;
  maxLat: number;
};

export type Boundaries = {
  arcs: BoundaryArc[];
  rings: { refs: number[]; minLon: number; maxLon: number; minLat: number; maxLat: number }[];
  coast: number[];
  pref: number[];
  muni: number[];
  /** 湖（国土数値情報「湖沼」。行政区域では陸の一部になってしまうため別に持つ）。輪は lon, lat の並び。 */
  lakes: { rings: Float64Array[]; minLon: number; maxLon: number; minLat: number; maxLat: number }[];
  /** 市区町村名（#1416）。`rings` はその名前の面を作る輪の添字、経緯度は面の内側の代表点。 */
  labels: MapLabel[];
};

export type MapLabel = {
  name: string;
  /** 都道府県名（タップした市町村の表示に使う。#1809）。古いデータでは空。 */
  prefecture: string;
  longitude: number;
  latitude: number;
  rings: number[];
  minLon: number;
  maxLon: number;
  minLat: number;
  maxLat: number;
};

export type BasemapPalette = {
  sea: string;
  land: string;
  coast: string;
  pref: string;
  muni: string;
};

export const LIGHT_PALETTE: BasemapPalette = { sea: "#d7e3ee", land: "#ffffff", coast: "#7b8a99", pref: "#8d93a0", muni: "#c3c8d0" };
export const DARK_PALETTE: BasemapPalette = { sea: "#16181c", land: "#25282d", coast: "#6f7a86", pref: "#69707c", muni: "#40454d" };

function isNumberArray(value: unknown): value is number[] {
  return Array.isArray(value) && value.every((item) => typeof item === "number");
}

/** 同梱JSONを検証して、描きやすい形（経緯度の配列）へ展開する。形が違えばnull。 */
export function parseBoundaries(json: unknown): Boundaries | null {
  if (typeof json !== "object" || json === null) return null;
  const data = json as Record<string, unknown>;
  const transform = data.transform as { scale?: unknown; translate?: unknown } | undefined;
  if (!transform || !isNumberArray(transform.scale) || !isNumberArray(transform.translate)) return null;
  if (!Array.isArray(data.arcs) || !Array.isArray(data.rings)) return null;
  if (!isNumberArray(data.coast) || !isNumberArray(data.pref) || !isNumberArray(data.muni)) return null;
  const [sx, sy] = transform.scale;
  const [tx, ty] = transform.translate;

  const arcs: BoundaryArc[] = [];
  for (const raw of data.arcs as unknown[]) {
    if (!Array.isArray(raw)) return null;
    const points = new Float64Array(raw.length * 2);
    let x = 0;
    let y = 0;
    let minLon = Infinity;
    let maxLon = -Infinity;
    let minLat = Infinity;
    let maxLat = -Infinity;
    for (let i = 0; i < raw.length; i++) {
      const delta = raw[i] as unknown;
      if (!isNumberArray(delta) || delta.length < 2) return null;
      x += delta[0];
      y += delta[1];
      const lon = x * sx + tx;
      const lat = y * sy + ty;
      points[i * 2] = lon;
      points[i * 2 + 1] = lat;
      if (lon < minLon) minLon = lon;
      if (lon > maxLon) maxLon = lon;
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
    }
    arcs.push({ points, minLon, maxLon, minLat, maxLat });
  }

  const rings: Boundaries["rings"] = [];
  for (const raw of data.rings as unknown[]) {
    if (!isNumberArray(raw)) return null;
    let minLon = Infinity;
    let maxLon = -Infinity;
    let minLat = Infinity;
    let maxLat = -Infinity;
    for (const ref of raw) {
      const arc = arcs[ref >= 0 ? ref : ~ref];
      if (!arc) return null;
      minLon = Math.min(minLon, arc.minLon);
      maxLon = Math.max(maxLon, arc.maxLon);
      minLat = Math.min(minLat, arc.minLat);
      maxLat = Math.max(maxLat, arc.maxLat);
    }
    rings.push({ refs: raw, minLon, maxLon, minLat, maxLat });
  }
  for (const list of [data.coast, data.pref, data.muni]) {
    if (list.some((index) => !arcs[index])) return null;
  }

  const lakes: Boundaries["lakes"] = [];
  if (!Array.isArray(data.lakes)) return null;
  for (const lake of data.lakes as unknown[]) {
    if (!Array.isArray(lake)) return null;
    let minLon = Infinity;
    let maxLon = -Infinity;
    let minLat = Infinity;
    let maxLat = -Infinity;
    const lakeRings: Float64Array[] = [];
    for (const ring of lake as unknown[]) {
      if (!isNumberArray(ring) || ring.length < 6 || ring.length % 2 !== 0) return null;
      for (let i = 0; i < ring.length; i += 2) {
        minLon = Math.min(minLon, ring[i]);
        maxLon = Math.max(maxLon, ring[i]);
        minLat = Math.min(minLat, ring[i + 1]);
        maxLat = Math.max(maxLat, ring[i + 1]);
      }
      lakeRings.push(Float64Array.from(ring));
    }
    lakes.push({ rings: lakeRings, minLon, maxLon, minLat, maxLat });
  }
  const labels: MapLabel[] = [];
  // 名前を持たない古いデータは、名前を出さないだけにする
  if (data.labels !== undefined) {
    if (!Array.isArray(data.labels)) return null;
    for (const raw of data.labels as unknown[]) {
      if (!Array.isArray(raw)) return null;
      const [name, longitude, latitude, refs, prefecture = ""] = raw as unknown[];
      if (typeof name !== "string" || typeof longitude !== "number" || typeof latitude !== "number") return null;
      if (!isNumberArray(refs) || refs.length === 0 || refs.some((index) => !rings[index])) return null;
      if (typeof prefecture !== "string") return null;
      labels.push({
        name,
        prefecture,
        longitude,
        latitude,
        rings: refs,
        minLon: Math.min(...refs.map((index) => rings[index].minLon)),
        maxLon: Math.max(...refs.map((index) => rings[index].maxLon)),
        minLat: Math.min(...refs.map((index) => rings[index].minLat)),
        maxLat: Math.max(...refs.map((index) => rings[index].maxLat)),
      });
    }
  }
  return { arcs, rings, coast: data.coast, pref: data.pref, muni: data.muni, lakes, labels };
}

/** 表示している範囲。枠の中心に（lat, lon）を置いたときの、世界のpx座標での左上。 */
export type BasemapView = { left: number; top: number; width: number; height: number; zoom: number };

/** 経緯度→ズーム `zoom` の世界px（Webメルカトル。雨雲タイル・マーカーと同じ式）。 */
export function worldPx(latitude: number, longitude: number, zoom: number): { x: number; y: number } {
  const world = 2 ** zoom * TILE_PX;
  const sinLat = Math.sin((latitude * Math.PI) / 180);
  return {
    x: ((longitude + 180) / 360) * world,
    y: (0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI)) * world,
  };
}

export function basemapView(latitude: number, longitude: number, zoom: number, width: number, height: number): BasemapView {
  const center = worldPx(latitude, longitude, zoom);
  return { left: center.x - width / 2, top: center.y - height / 2, width, height, zoom };
}

type Box = { minLon: number; maxLon: number; minLat: number; maxLat: number };

/** 枠に掛かる（または1px以上の大きさがある）か。余白 `pad` px ぶん広く見る。 */
export function boxVisible(box: Box, view: BasemapView, pad = 8): boolean {
  const a = worldPx(box.maxLat, box.minLon, view.zoom); // 左上
  const b = worldPx(box.minLat, box.maxLon, view.zoom); // 右下
  if (b.x - a.x < 0.5 && b.y - a.y < 0.5) return false;
  return b.x >= view.left - pad && a.x <= view.left + view.width + pad && b.y >= view.top - pad && a.y <= view.top + view.height + pad;
}

/** 描画に使うCanvasの最小の形（テストで差し替えられるように）。 */
export type BasemapContext = {
  fillStyle: string | CanvasGradient | CanvasPattern;
  strokeStyle: string | CanvasGradient | CanvasPattern;
  lineWidth: number;
  lineJoin: CanvasLineJoin;
  fillRect(x: number, y: number, w: number, h: number): void;
  beginPath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  closePath(): void;
  fill(rule?: CanvasFillRule): void;
  stroke(): void;
};

function tracePoints(ctx: BasemapContext, arc: BoundaryArc, view: BasemapView, reverse: boolean, skipFirst: boolean, move: boolean) {
  const count = arc.points.length / 2;
  const world = 2 ** view.zoom * TILE_PX;
  for (let n = skipFirst ? 1 : 0; n < count; n++) {
    const i = reverse ? count - 1 - n : n;
    const lon = arc.points[i * 2];
    const lat = arc.points[i * 2 + 1];
    const sinLat = Math.sin((lat * Math.PI) / 180);
    const x = ((lon + 180) / 360) * world - view.left;
    const y = (0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI)) * world - view.top;
    if (move && n === (skipFirst ? 1 : 0)) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
}

/** 背景地図を描く。海→陸→市町村境→都道府県境→湖（海の色で重ねる）→海岸線の順。 */
export function drawBasemap(ctx: BasemapContext, data: Boundaries, view: BasemapView, palette: BasemapPalette): void {
  ctx.fillStyle = palette.sea;
  ctx.fillRect(0, 0, view.width, view.height);

  ctx.fillStyle = palette.land;
  ctx.beginPath();
  for (const ring of data.rings) {
    if (!boxVisible(ring, view)) continue;
    let first = true;
    for (const ref of ring.refs) {
      const reverse = ref < 0;
      tracePoints(ctx, data.arcs[reverse ? ~ref : ref], view, reverse, !first, first);
      first = false;
    }
    ctx.closePath();
  }
  ctx.fill("evenodd");

  ctx.lineJoin = "round";
  const strokeArcs = (indices: number[], color: string, width: number) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    for (const index of indices) {
      const arc = data.arcs[index];
      if (!boxVisible(arc, view)) continue;
      tracePoints(ctx, arc, view, false, false, true);
    }
    ctx.stroke();
  };
  if (view.zoom >= MUNI_MIN_ZOOM) strokeArcs(data.muni, palette.muni, 0.8);
  strokeArcs(data.pref, palette.pref, 1.4);

  // 湖は行政区域の面の上に重ねる（境界線も隠れる）。湖の中の島は偶奇規則で抜ける
  const world = 2 ** view.zoom * TILE_PX;
  let lakeCount = 0;
  ctx.beginPath();
  for (const lake of data.lakes) {
    if (!boxVisible(lake, view)) continue;
    for (const ring of lake.rings) {
      for (let i = 0; i < ring.length; i += 2) {
        const sinLat = Math.sin((ring[i + 1] * Math.PI) / 180);
        const x = ((ring[i] + 180) / 360) * world - view.left;
        const y = (0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI)) * world - view.top;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
      lakeCount++;
    }
  }
  ctx.fillStyle = palette.sea;
  ctx.fill("evenodd");
  if (lakeCount > 0) {
    ctx.strokeStyle = palette.coast;
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  strokeArcs(data.coast, palette.coast, 1);
}

/** 点が輪（弧の参照の列）の内側か。偶奇規則の射影なしの経緯度でよい（輪は小さく、境界の近似で足りる）。 */
function ringContains(data: Boundaries, ring: Boundaries["rings"][number], latitude: number, longitude: number): boolean {
  if (longitude < ring.minLon || longitude > ring.maxLon || latitude < ring.minLat || latitude > ring.maxLat) return false;
  let inside = false;
  let prev: [number, number] | null = null;
  const visit = (lon: number, lat: number) => {
    if (prev) {
      const [x1, y1] = prev;
      if (y1 > latitude !== lat > latitude && longitude < ((lon - x1) * (latitude - y1)) / (lat - y1) + x1) inside = !inside;
    }
    prev = [lon, lat];
  };
  for (const ref of ring.refs) {
    const reverse = ref < 0;
    const arc = data.arcs[reverse ? ~ref : ref];
    const count = arc.points.length / 2;
    for (let n = 0; n < count; n++) {
      const i = reverse ? count - 1 - n : n;
      visit(arc.points[i * 2], arc.points[i * 2 + 1]);
    }
  }
  return inside;
}

/**
 * 点を含む行政区域の面（市区町村）。湖や飛び地の穴は別の輪なので、含む輪のうち最も小さいものを選ぶ。
 * 海上など、どの輪にも入らなければnull（呼び出し側は点で表示する）。
 */
export function findAreaRing(data: Boundaries, latitude: number, longitude: number): Boundaries["rings"][number] | null {
  let best: Boundaries["rings"][number] | null = null;
  let bestSize = Infinity;
  for (const ring of data.rings) {
    const size = (ring.maxLon - ring.minLon) * (ring.maxLat - ring.minLat);
    if (size >= bestSize) continue;
    if (ringContains(data, ring, latitude, longitude)) {
      best = ring;
      bestSize = size;
    }
  }
  return best;
}

/** 点を含む市区町村（名前つき）。海上・所属未定地はnull。 */
export function areaAt(data: Boundaries, latitude: number, longitude: number): MapLabel | null {
  const ring = findAreaRing(data, latitude, longitude);
  if (!ring) return null;
  const index = data.rings.indexOf(ring);
  return data.labels.find((label) => label.rings.includes(index)) ?? null;
}

/** 内側の点を探す刻み（度。URLの座標の丸めと同じ）と、代表点から広げる最大の段数。 */
const GRID_DEG = 0.01;
const GRID_STEPS = 40;

/**
 * その市町村の天気を開く座標（#1809）。天気のURLは小数2桁に丸めるので、**丸めた後も市町村の面の内側にある点**を返す
 * （外だと、切り替えた先で隣の市町村が強調される）。`preferred`（地名検索の代表地点）→ 面の代表点 → 代表点の周りの順に試す。
 */
export function weatherPointFor(
  data: Boundaries,
  label: MapLabel,
  preferred: { latitude: number; longitude: number } | null,
): { latitude: number; longitude: number } {
  const round = (value: number) => Math.round(value * 100) / 100;
  const inside = (latitude: number, longitude: number) => areaAt(data, latitude, longitude) === label;
  for (const point of preferred ? [preferred, label] : [label]) {
    const rounded = { latitude: round(point.latitude), longitude: round(point.longitude) };
    if (inside(rounded.latitude, rounded.longitude)) return rounded;
  }
  for (let step = 1; step <= GRID_STEPS; step++) {
    for (let i = -step; i <= step; i++) {
      for (let j = -step; j <= step; j++) {
        if (Math.max(Math.abs(i), Math.abs(j)) !== step) continue;
        const latitude = round(label.latitude + i * GRID_DEG);
        const longitude = round(label.longitude + j * GRID_DEG);
        if (inside(latitude, longitude)) return { latitude, longitude };
      }
    }
  }
  return { latitude: round(label.latitude), longitude: round(label.longitude) };
}

/** 選んだ地区を塗り・縁取りで強調する（雨雲の上に重ねる専用のCanvas用。海は透明のまま）。 */
export function drawAreaHighlight(
  ctx: BasemapContext,
  data: Boundaries,
  ring: Boundaries["rings"][number] | Boundaries["rings"][number][],
  view: BasemapView,
  fill: string,
  stroke: string,
): void {
  ctx.beginPath();
  for (const one of Array.isArray(ring) ? ring : [ring]) {
    let first = true;
    for (const ref of one.refs) {
      const reverse = ref < 0;
      tracePoints(ctx, data.arcs[reverse ? ~ref : ref], view, reverse, !first, first);
      first = false;
    }
    ctx.closePath();
  }
  ctx.fillStyle = fill;
  ctx.fill(Array.isArray(ring) ? "evenodd" : undefined);
  ctx.lineJoin = "round";
  ctx.strokeStyle = stroke;
  ctx.lineWidth = 2.5;
  ctx.stroke();
}

/** 画面上の四角（px。枠の左上が原点）。 */
export type ScreenBox = { left: number; top: number; right: number; bottom: number };

export type PlacedLabel = { name: string; x: number; y: number; selected: boolean };

export type LabelLayoutOptions = {
  /** 文字の幅（px）。 */
  measure: (name: string, selected: boolean) => number;
  lineHeight: number;
  /** 選んでいる地区の輪。その名前を最優先で置く。 */
  selected: Boundaries["rings"][number] | null;
  /** 名前を重ねない場所（地図の上のボタンや地点の点）。 */
  avoid: ScreenBox[];
};

/** 枠の端から名前を離す幅（px）。 */
const LABEL_EDGE = 3;
/** 代表点が使えないときに、面を横に切って置き場を探す高さ（見えている範囲に対する割合。真ん中から順に試す）。 */
const SCAN_LEVELS = [0.5, 0.35, 0.65, 0.2, 0.8, 0.08, 0.92];

function toScreen(longitude: number, latitude: number, view: BasemapView): [number, number] {
  const point = worldPx(latitude, longitude, view.zoom);
  return [point.x - view.left, point.y - view.top];
}

/** 高さ `y` の横線が、輪の集まり（偶奇規則）の内側を通る区間。 */
function spansAt(shapes: [number, number][][], y: number): [number, number][] {
  const crossings: number[] = [];
  for (const points of shapes) {
    for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
      const [x1, y1] = points[i];
      const [x2, y2] = points[j];
      if (y1 > y !== y2 > y) crossings.push(((x2 - x1) * (y - y1)) / (y2 - y1) + x1);
    }
  }
  crossings.sort((a, b) => a - b);
  const spans: [number, number][] = [];
  for (let i = 0; i + 1 < crossings.length; i += 2) spans.push([crossings[i], crossings[i + 1]]);
  return spans;
}

function subtractSpans(spans: [number, number][], holes: [number, number][]): [number, number][] {
  let result = spans;
  for (const [from, to] of holes) {
    result = result.flatMap(([a, b]): [number, number][] => {
      if (to <= a || from >= b) return [[a, b]];
      const rest: [number, number][] = [];
      if (from > a) rest.push([a, from]);
      if (to < b) rest.push([to, b]);
      return rest;
    });
  }
  return result;
}

/**
 * 市区町村名の置き場所を決める（#1416）。選んでいる地区、次に画面で大きい順に置き、重なるものと面が名前より小さいものは省く
 * （拡大すると増える）。代表点が枠の外にある・塞がっているときは、見えている部分の中に置き直す。
 */
export function layoutLabels(data: Boundaries, view: BasemapView, options: LabelLayoutOptions): PlacedLabel[] {
  if (view.zoom < MUNI_MIN_ZOOM) return [];
  const { measure, lineHeight, avoid } = options;
  const selectedIndex = options.selected ? data.rings.indexOf(options.selected) : -1;

  const candidates = data.labels
    .filter((label) => boxVisible(label, view, 0))
    .map((label) => {
      const [left, top] = toScreen(label.minLon, label.maxLat, view);
      const [right, bottom] = toScreen(label.maxLon, label.minLat, view);
      return { label, left, top, right, bottom, selected: label.rings.includes(selectedIndex) };
    })
    .sort((a, b) => Number(b.selected) - Number(a.selected) || (b.right - b.left) * (b.bottom - b.top) - (a.right - a.left) * (a.bottom - a.top));

  const taken = [...avoid];
  const placed: PlacedLabel[] = [];
  const boxAt = (x: number, y: number, width: number): ScreenBox => ({
    left: x - width / 2,
    top: y - lineHeight / 2,
    right: x + width / 2,
    bottom: y + lineHeight / 2,
  });
  const free = (box: ScreenBox) =>
    box.left >= LABEL_EDGE &&
    box.top >= LABEL_EDGE &&
    box.right <= view.width - LABEL_EDGE &&
    box.bottom <= view.height - LABEL_EDGE &&
    !taken.some((other) => other.left < box.right && other.right > box.left && other.top < box.bottom && other.bottom > box.top);

  let lakes: [number, number][][] | null = null;
  for (const { label, left, top, right, bottom, selected } of candidates) {
    const width = measure(label.name, selected);
    const visibleTop = Math.max(top, 0);
    const visibleBottom = Math.min(bottom, view.height);
    if (Math.min(right, view.width) - Math.max(left, 0) < width || visibleBottom - visibleTop < lineHeight) continue;

    let [x, y] = toScreen(label.longitude, label.latitude, view);
    if (!free(boxAt(x, y, width))) {
      const shapes = label.rings.map((index) =>
        data.rings[index].refs.flatMap((ref) => {
          const arc = data.arcs[ref >= 0 ? ref : ~ref];
          const points = Array.from({ length: arc.points.length / 2 }, (_, i) => toScreen(arc.points[i * 2], arc.points[i * 2 + 1], view));
          return ref >= 0 ? points : points.reverse();
        }),
      );
      lakes ??= data.lakes
        .filter((lake) => boxVisible(lake, view))
        .flatMap((lake) => lake.rings.map((ring) => Array.from({ length: ring.length / 2 }, (_, i) => toScreen(ring[i * 2], ring[i * 2 + 1], view))));
      let found = false;
      for (const level of SCAN_LEVELS) {
        const lineY = visibleTop + (visibleBottom - visibleTop) * level;
        const spans = subtractSpans(spansAt(shapes, lineY), spansAt(lakes, lineY))
          .map(([a, b]): [number, number] => [Math.max(a, LABEL_EDGE), Math.min(b, view.width - LABEL_EDGE)])
          .filter(([a, b]) => b - a >= width && free(boxAt((a + b) / 2, lineY, width)))
          .sort((a, b) => b[1] - b[0] - (a[1] - a[0]));
        if (spans.length === 0) continue;
        x = (spans[0][0] + spans[0][1]) / 2;
        y = lineY;
        found = true;
        break;
      }
      if (!found) continue;
    }
    taken.push(boxAt(x, y, width));
    placed.push({ name: label.name, x, y, selected });
  }
  return placed;
}
