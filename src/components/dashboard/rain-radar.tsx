"use client";

import { CloudRain, Crosshair, LocateFixed, Maximize2, Minus, Pause, Play, Plus, X, Zap } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useTransition } from "react";

import { useSetSwitchingPlace } from "@/components/weather/place-switching";
import { jstTimeLabel } from "@/lib/day-key";
import { locateOnce, locatePermission } from "@/lib/geolocation";
import { cn } from "@/lib/utils";
import { weatherHref } from "@/lib/weather/place-input";
import {
  RADAR_FORECAST_TIMES_URL,
  RADAR_LONG_TIMES_URL,
  RADAR_PAST_TIMES_URL,
  RADAR_THUNDER_TIMES_URL,
  RADAR_ZOOM_DEFAULT,
  RADAR_ZOOM_MAX,
  RADAR_ZOOM_MIN,
  THUNDER_TILE_ZOOM_MAX,
  type RadarFrame,
  type RadarTime,
  type RadarTile,
  buildFrames,
  carryFrameIndex,
  clampZoom,
  frameDate,
  hoursAfter,
  isInRadarArea,
  panCenter,
  parseLongRangeTimes,
  parseTargetTimes,
  parseThunderTimes,
  rainTileUrl,
  scaleLabel,
  splitZoom,
  thunderFrameFor,
  thunderTileUrl,
  tilesFor,
  viewWidthKm,
} from "@/lib/weather/radar";
import {
  type Boundaries,
  DARK_PALETTE,
  LIGHT_PALETTE,
  type MapLabel,
  areaAt,
  basemapView,
  drawAreaHighlight,
  drawBasemap,
  findAreaRing,
  layoutLabels,
  parseBoundaries,
  weatherPointFor,
  worldPx,
} from "@/lib/weather/radar-basemap";

/**
 * 雨雲レーダー（#654）。天気ページの末尾に出す。「大きく表示」を押すと同じ中身を `<dialog>` へ移し、市区町村名を重ねる（#1416）。
 * 位置・拡大率・時刻はこの部品が持つので、開閉しても変わらない。地図の要素は開閉で作り直されるので、要素はstateで持つ
 *
 * - **雨雲タイルはブラウザから気象庁へ直接取りに行く。** 相手に見えるのはIPとタイル番号（約30km単位）で、正確な座標は
 *   渡さず、リファラも送らない。**背景地図（#1068）は同梱の境界データ（`public/radar/japan-boundaries.json`）をCanvasで描く**（外へは取りに行かない）。サーバー経由にしないのは、middlewareがタイル1枚ごとにSupabaseへ往復するため（認証を外せば公開プロキシになる）
 * - **取れなかったタイルを「雨なし」に見せない**（#214）。雨雲タイルが失敗したコマは、地図の下に赤で知らせる
 * - 雨雲のコマは開いた時点では「今」だけを読み、動かしたときに読む。再生は表示中のコマが出揃ってから次へ進むので、遅い回線でも飛ばない
 */

const BOUNDARIES_URL = "/radar/japan-boundaries.json";
const FRAME_MS = 500;
/** 枠の外へ余分に読むタイルの幅（動かした直後に地図が欠けないように）。 */
const TILE_MARGIN_PX = 128;
const KEY_PAN_PX = 64;
/** 選んだ地区の塗りと縁取り（#1073）。雨雲の上に重ねるので半透明。 */
const AREA_FILL = "rgba(224, 96, 62, 0.22)";
const AREA_STROKE = "#e0603e";
/** タップした市町村（#1809）。選んでいる地区と区別できるように青の点線にする。 */
const TAP_FILL = "rgba(37, 99, 235, 0.2)";
const TAP_STROKE = "#2563eb";
/** これより指が動いたらドラッグ（px）。 */
const TAP_SLOP_PX = 6;
/** 吹き出しの半分の幅の見込み（枠からはみ出さないように寄せる）と、上に出すのに必要な高さ。 */
const CALLOUT_HALF_PX = 120;
const CALLOUT_HEIGHT_PX = 68;
/** 市区町村名の文字（大きい表示だけ。#1416）。 */
const LABEL_FONT = "-apple-system, BlinkMacSystemFont, 'Hiragino Sans', 'Noto Sans JP', sans-serif";
const LIGHT_LABEL = { text: "#3a4356", selected: "#a63a1f", halo: "rgba(255,255,255,0.92)" };
const DARK_LABEL = { text: "#d5dae3", selected: "#ffab91", halo: "rgba(20,22,26,0.9)" };
const GEO_TIMEOUT_MS = 8_000;
const TIMES_TIMEOUT_MS = 10_000;
/** 開いている間に一覧を取り直す間隔（実況は5分ごとに増える）。 */
const REFRESH_MS = 5 * 60_000;

const LEGEND = [
  { color: "#a0d2ff", label: "1" },
  { color: "#218cff", label: "5" },
  { color: "#0041ff", label: "10" },
  { color: "#faf500", label: "20" },
  { color: "#ff9900", label: "30" },
  { color: "#ff2800", label: "50" },
  { color: "#b40068", label: "80" },
];

/** 雷ナウキャストの活動度（#1499）。色は気象庁のタイルのパレットに合わせる。 */
const THUNDER_LEGEND = [
  { color: "#ffffff", label: "1 雷の可能性" },
  { color: "#faf500", label: "2 雷あり" },
  { color: "#ffaa00", label: "3 激しい雷" },
  { color: "#ff2800", label: "4 非常に激しい雷" },
];

const KIND_LABEL: Record<RadarFrame["kind"], string> = { past: "実況", now: "今", forecast: "予報" };

function frameLabel(frame: RadarFrame): string {
  return `${jstTimeLabel(frameDate(frame.validtime))} ${KIND_LABEL[frame.kind]}`;
}

async function fetchTimes(url: string, parse: (json: unknown) => RadarTime[] = parseTargetTimes) {
  const response = await fetch(url, { referrerPolicy: "no-referrer", signal: AbortSignal.timeout(TIMES_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return parse(await response.json());
}

function TileImage({
  src,
  tile,
  onDone,
  onFailed,
}: {
  src: string;
  tile: RadarTile;
  onDone: () => void;
  onFailed?: () => void;
}) {
  return (
    // eslint-disable-next-line @next/next/no-img-element -- 外部のタイルをそのまま並べる。最適化を通すとサーバー経由になる
    <img
      src={src}
      alt=""
      width={256}
      height={256}
      draggable={false}
      referrerPolicy="no-referrer"
      onLoad={onDone}
      onError={() => {
        onDone();
        onFailed?.();
      }}
      className="absolute max-w-none select-none"
      style={{ left: tile.left, top: tile.top }}
    />
  );
}

export function RainRadar({
  latitude,
  longitude,
  centerLabel = "現在地",
}: {
  latitude: number;
  longitude: number;
  /** 地図の中心の点の読み上げ名（天気ページでは選んだ地点の名前を渡す）。 */
  centerLabel?: string;
}) {
  const [frames, setFrames] = useState<RadarFrame[] | null>(null);
  const [hasForecast, setHasForecast] = useState(true);
  const [hasLongRange, setHasLongRange] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [index, setIndex] = useState(0);
  const [zoom, setZoom] = useState<number>(RADAR_ZOOM_DEFAULT);
  // 地図の中心（ドラッグで動く）。null＝選んだ地点のまま
  const [panned, setPanned] = useState<{ latitude: number; longitude: number } | null>(null);
  const [playing, setPlaying] = useState(false);
  const [size, setSize] = useState({ width: 0, height: 0 });
  // 読み込みに手を付けたコマ（validtime）。開いた時点では「今」だけ。
  const [requested, setRequested] = useState<ReadonlySet<string>>(new Set());
  const [settled, setSettled] = useState<ReadonlySet<string>>(new Set());
  const [failed, setFailed] = useState<ReadonlySet<string>>(new Set());
  const [shownTime, setShownTime] = useState<string | null>(null);
  const [boundaries, setBoundaries] = useState<Boundaries | null>(null);
  const [baseFailed, setBaseFailed] = useState(false);
  const [dark, setDark] = useState(false);
  const [dpr, setDpr] = useState(1);
  const [mapNode, setMapNode] = useState<HTMLDivElement | null>(null);
  const [expanded, setExpanded] = useState(false);
  // 雷の重ね表示（#1499）。全画面を開いている間だけ。時刻の一覧はオンにしたときに取る
  const [showThunder, setShowThunder] = useState(false);
  const [thunderTimes, setThunderTimes] = useState<RadarTime[] | null>(null);
  const [thunderLoadFailed, setThunderLoadFailed] = useState(false);
  const [thunderTilesFailed, setThunderTilesFailed] = useState<ReadonlySet<string>>(new Set());
  // 開いている間、後ろのページの高さが縮んでスクロール位置がずれないようにする
  const [heldHeight, setHeldHeight] = useState<number | undefined>(undefined);
  const inlineRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const expandButtonRef = useRef<HTMLButtonElement>(null);
  const wasExpanded = useRef(false);
  const labelCanvasRef = useRef<HTMLCanvasElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const areaCanvasRef = useRef<HTMLCanvasElement>(null);
  // 端末の現在地（#1073）。端末の中だけで使い、保存も送信もしない。null＝未取得
  const [here, setHere] = useState<{ latitude: number; longitude: number } | null>(null);
  const [locating, setLocating] = useState(false);
  const [locateError, setLocateError] = useState<string | null>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinchRef = useRef<{ distance: number; zoom: number } | null>(null);
  // 1本指のまま動かさずに離したらタップ
  const gestureRef = useRef<{ x: number; y: number; dragging: boolean } | null>(null);
  // タップした市町村と、吹き出しを出す位置（#1809）
  const [tapped, setTapped] = useState<{ label: MapLabel; latitude: number; longitude: number } | null>(null);
  const [opening, startOpening] = useTransition();
  const [locatingArea, setLocatingArea] = useState(false);
  const router = useRouter();
  // 切り替え中は画面側で前の市町村の表示を消す（#1818）。取り消し・取り外しで戻る
  const setSwitching = useSetSwitchingPlace();
  const switchingTo = (locatingArea || opening) && tapped ? tapped.label.name : null;
  useEffect(() => {
    setSwitching(switchingTo);
    return () => setSwitching(null);
  }, [switchingTo, setSwitching]);
  // 代表地点を取りに行っている間の取り消し（#1815）
  const openingRef = useRef<AbortController | null>(null);
  const viewRef = useRef({ latitude, longitude, zoom: RADAR_ZOOM_DEFAULT });
  // 取り直しの非同期処理から「いま見ているコマ」を読むための控え（描画には使わない）。
  const currentRef = useRef<RadarFrame | undefined>(undefined);

  const current = frames?.[index];
  useEffect(() => {
    currentRef.current = current;
  }, [current]);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      const [past, forecast, longRange] = await Promise.allSettled([
        fetchTimes(RADAR_PAST_TIMES_URL),
        fetchTimes(RADAR_FORECAST_TIMES_URL),
        fetchTimes(RADAR_LONG_TIMES_URL, parseLongRangeTimes),
      ]);
      if (cancelled) return;
      const built = buildFrames(
        past.status === "fulfilled" ? past.value : [],
        forecast.status === "fulfilled" ? forecast.value : [],
        longRange.status === "fulfilled" ? longRange.value : [],
      );
      if (built.length === 0) {
        if (past.status === "rejected") console.error("[aide-bot] 雨雲の時刻を取得できなかった", past.reason);
        // 取り直しの失敗では、表示中のレーダーを消さない
        if (!currentRef.current) setLoadFailed(true);
        return;
      }
      setLoadFailed(false);
      setHasForecast(built.some((frame) => frame.kind === "forecast"));
      setHasLongRange(longRange.status === "fulfilled" && longRange.value.length > 0);
      const nextIndex = carryFrameIndex(currentRef.current, built);
      setFrames(built);
      setIndex(nextIndex);
      setRequested((prev) => new Set(prev).add(built[nextIndex].validtime));
    }
    function refreshIfVisible() {
      if (document.visibilityState === "visible") void load();
    }
    void load();
    const timer = setInterval(refreshIfVisible, REFRESH_MS);
    document.addEventListener("visibilitychange", refreshIfVisible);
    return () => {
      cancelled = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refreshIfVisible);
    };
  }, [retry]);

  // 雷ナウキャストの時刻（#1499）。オンの間だけ取り、実況と同じ間隔で取り直す
  useEffect(() => {
    if (!showThunder) return;
    let cancelled = false;
    async function loadThunder() {
      try {
        const times = await fetchTimes(RADAR_THUNDER_TIMES_URL, parseThunderTimes);
        if (cancelled) return;
        if (times.length === 0) throw new Error("雷の時刻が空");
        setThunderTimes(times);
        setThunderLoadFailed(false);
      } catch (error) {
        if (cancelled) return;
        console.error("[aide-bot] 雷の時刻を取得できなかった", error);
        // 取り直しの失敗では、表示中の雷を消さない
        setThunderTimes((prev) => {
          if (!prev) setThunderLoadFailed(true);
          return prev;
        });
      }
    }
    void loadThunder();
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void loadThunder();
    }, REFRESH_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [showThunder]);

  // 背景地図の境界データと市区町村名（同梱。約2MB・gzipで約640KB）。開いたときに1回だけ読む
  useEffect(() => {
    let cancelled = false;
    fetch(BOUNDARIES_URL, { signal: AbortSignal.timeout(TIMES_TIMEOUT_MS * 3) })
      .then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json();
      })
      .then((json) => {
        if (cancelled) return;
        const parsed = parseBoundaries(json);
        if (parsed) setBoundaries(parsed);
        else setBaseFailed(true);
      })
      .catch((error) => {
        if (cancelled) return;
        console.error("[aide-bot] 背景地図のデータを取得できなかった", error);
        setBaseFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // ダークモードと画面の細かさ（Retinaでもくっきり描くため）。描画中に読むとサーバーとずれるのでeffectで取る
  useEffect(() => {
    const query = window.matchMedia("(prefers-color-scheme: dark)");
    const update = () => {
      setDark(query.matches);
      setDpr(window.devicePixelRatio || 1);
    };
    update();
    query.addEventListener("change", update);
    window.addEventListener("resize", update);
    return () => {
      query.removeEventListener("change", update);
      window.removeEventListener("resize", update);
    };
  }, []);

  // 枠の大きさに掛かるタイルだけを読む。
  useLayoutEffect(() => {
    const node = mapNode;
    if (!node) return;
    const measure = () => setSize({ width: node.clientWidth, height: node.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [mapNode]);

  const centerLat = panned?.latitude ?? latitude;
  const centerLon = panned?.longitude ?? longitude;
  const { tileZoom, scale } = splitZoom(zoom);
  // 拡大率ぶん、枠より広い（または狭い）範囲のタイルを読み、中心から拡大率を掛けて枠に収める
  const innerWidth = size.width / scale + TILE_MARGIN_PX * 2;
  const innerHeight = size.height / scale + TILE_MARGIN_PX * 2;
  const tiles = useMemo(
    () => tilesFor(centerLat, centerLon, tileZoom, innerWidth, innerHeight),
    [centerLat, centerLon, tileZoom, innerWidth, innerHeight],
  );
  // 背景地図の描画。ズームは連続値のまま描く（CSSの拡大でぼかさない）
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !boundaries || size.width === 0 || size.height === 0) return;
    const ratio = Math.min(dpr, 3);
    canvas.width = Math.round(size.width * ratio);
    canvas.height = Math.round(size.height * ratio);
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    drawBasemap(ctx, boundaries, basemapView(centerLat, centerLon, zoom, size.width, size.height), dark ? DARK_PALETTE : LIGHT_PALETTE);
  }, [mapNode, boundaries, centerLat, centerLon, zoom, size.width, size.height, dpr, dark]);

  useEffect(() => {
    viewRef.current = { latitude: centerLat, longitude: centerLon, zoom };
  }, [centerLat, centerLon, zoom]);

  // 中心の点（選んだ地点）の枠内の位置。地図を動かすと一緒に動く
  const markerOffset = (() => {
    const at = (lat: number, lon: number) => {
      const world = 2 ** zoom * 256;
      const sin = Math.sin((lat * Math.PI) / 180);
      return { x: ((lon + 180) / 360) * world, y: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * world };
    };
    const target = at(latitude, longitude);
    const center = at(centerLat, centerLon);
    return { x: target.x - center.x, y: target.y - center.y };
  })();
  const markerVisible = Math.abs(markerOffset.x) < size.width / 2 && Math.abs(markerOffset.y) < size.height / 2;

  // 選んだ地点を含む市区町村。見つからない（海上・データ未読込）ときは点で出す
  const areaRing = useMemo(() => (boundaries ? findAreaRing(boundaries, latitude, longitude) : null), [boundaries, latitude, longitude]);
  useEffect(() => {
    const canvas = areaCanvasRef.current;
    if (!canvas || size.width === 0 || size.height === 0) return;
    const ratio = Math.min(dpr, 3);
    canvas.width = Math.round(size.width * ratio);
    canvas.height = Math.round(size.height * ratio);
    const ctx = canvas.getContext("2d");
    if (!ctx || !boundaries) return;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    const view = basemapView(centerLat, centerLon, zoom, size.width, size.height);
    if (areaRing) drawAreaHighlight(ctx, boundaries, areaRing, view, AREA_FILL, AREA_STROKE);
    if (tapped && !(areaRing && tapped.label.rings.includes(boundaries.rings.indexOf(areaRing)))) {
      ctx.setLineDash([6, 3]);
      const rings = tapped.label.rings.map((index) => boundaries.rings[index]);
      drawAreaHighlight(ctx, boundaries, rings, view, TAP_FILL, TAP_STROKE);
      ctx.setLineDash([]);
    }
  }, [mapNode, boundaries, areaRing, tapped, centerLat, centerLon, zoom, size.width, size.height, dpr]);

  // 現在地。位置は1回だけ取り、追跡しない。許可済みなら開いたときに点だけ出す（地図は動かさない）
  const locate = (recenter: boolean) => {
    setLocating(true);
    setLocateError(null);
    // iOSの殻では端末の位置情報から取る（#1087。`locateOnce()`）
    void locateOnce({ timeoutMs: GEO_TIMEOUT_MS, maximumAgeMs: 60_000 }).then((result) => {
      setLocating(false);
      if (result.status === "unsupported") {
        setLocateError("この端末では現在地を取得できません。");
        return;
      }
      if (result.status !== "ok") {
        setLocateError("現在地を取得できませんでした。位置情報の許可を確認してください。");
        return;
      }
      const next = { latitude: result.latitude, longitude: result.longitude };
      if (!isInRadarArea(next.latitude, next.longitude)) {
        setLocateError("現在地がレーダーの範囲の外です。");
        return;
      }
      setHere(next);
      if (recenter) {
        setPanned(next);
        const now = currentRef.current;
        if (now) setRequested(new Set([now.validtime]));
        setPlaying(false);
      }
    });
  };
  useEffect(() => {
    let cancelled = false;
    void locatePermission().then((permission) => {
      if (!cancelled && permission === "granted") locate(false);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const hereOffset = (() => {
    if (!here) return null;
    const world = 2 ** zoom * 256;
    const at = (lat: number, lon: number) => {
      const sin = Math.sin((lat * Math.PI) / 180);
      return { x: ((lon + 180) / 360) * world, y: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * world };
    };
    const target = at(here.latitude, here.longitude);
    const center = at(centerLat, centerLon);
    return { x: target.x - center.x, y: target.y - center.y };
  })();
  const hereVisible = !!hereOffset && Math.abs(hereOffset.x) < size.width / 2 && Math.abs(hereOffset.y) < size.height / 2;

  const moved = panned !== null || zoom !== RADAR_ZOOM_DEFAULT;

  // 市区町村名は大きい表示のときだけ、雨雲と地区の強調の上に重ねる（#1416）
  useEffect(() => {
    const canvas = labelCanvasRef.current;
    if (!expanded || !canvas || !boundaries || size.width === 0 || size.height === 0) return;
    const ratio = Math.min(dpr, 3);
    canvas.width = Math.round(size.width * ratio);
    canvas.height = Math.round(size.height * ratio);
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    const fontSize = size.width >= 640 ? 14 : 12.5;
    const fontOf = (selected: boolean) => `${selected ? 700 : 600} ${fontSize}px ${LABEL_FONT}`;
    const view = basemapView(centerLat, centerLon, zoom, size.width, size.height);
    // 地図の上のボタンと、地点の点には重ねない
    const dot = (latitude: number, longitude: number) => {
      const point = worldPx(latitude, longitude, zoom);
      const x = point.x - view.left;
      const y = point.y - view.top;
      return { left: x - 10, top: y - 10, right: x + 10, bottom: y + 10 };
    };
    const avoid = [
      { left: 0, top: 0, right: 108, bottom: 76 },
      { left: size.width - 80, top: 0, right: size.width, bottom: 34 },
      { left: size.width - 60, top: size.height - 108, right: size.width, bottom: size.height },
      ...(moved ? [{ left: 0, top: size.height - 52, right: 160, bottom: size.height }] : []),
      ...(here ? [dot(here.latitude, here.longitude)] : []),
      ...(areaRing ? [] : [dot(latitude, longitude)]),
    ];
    const labels = layoutLabels(boundaries, view, {
      measure: (name, selected) => {
        ctx.font = fontOf(selected);
        return ctx.measureText(name).width + 6;
      },
      lineHeight: fontSize + 6,
      selected: areaRing,
      avoid,
    });
    const colors = dark ? DARK_LABEL : LIGHT_LABEL;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.lineJoin = "round";
    ctx.lineWidth = 3.5;
    ctx.strokeStyle = colors.halo;
    for (const label of labels) {
      ctx.font = fontOf(label.selected);
      ctx.fillStyle = label.selected ? colors.selected : colors.text;
      ctx.strokeText(label.name, label.x, label.y);
      ctx.fillText(label.name, label.x, label.y);
    }
  }, [expanded, mapNode, boundaries, areaRing, centerLat, centerLon, zoom, size.width, size.height, dpr, dark, moved, here, latitude, longitude]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (expanded) {
      if (dialog && !dialog.open) {
        dialog.showModal();
        // 開いた直後に閉じるボタンへ枠が付かないよう、枠全体にフォーカスを置く
        dialog.focus();
      }
    } else if (wasExpanded.current) {
      // ボタンは作り直されるので、フォーカスは自分で戻す
      expandButtonRef.current?.focus({ preventScroll: true });
    }
    wasExpanded.current = expanded;
  }, [expanded]);

  // 開閉で枠の大きさが変わるので、移動と同じく読むコマを1つに絞る
  const changeExpanded = (next: boolean) => {
    stopForMove();
    pointers.current.clear();
    pinchRef.current = null;
    if (next) setHeldHeight(inlineRef.current?.offsetHeight);
    else setShowThunder(false);
    setExpanded(next);
  };

  // 動かす・拡大縮小するときは再生を止め、読むコマを表示中の1つへ絞る（全コマ×新しい範囲のタイルを一度に要求しない）
  const stopForMove = () => {
    setPlaying(false);
    const now = currentRef.current;
    if (now) setRequested(new Set([now.validtime]));
  };
  const zoomBy = (delta: number) => {
    stopForMove();
    setZoom((value) => clampZoom(value + delta));
  };
  const dragBy = (dx: number, dy: number) => {
    const view = viewRef.current;
    if (dx !== 0 || dy !== 0) stopForMove();
    setPanned(panCenter(view.latitude, view.longitude, view.zoom, dx, dy));
  };
  const resetView = () => {
    setPanned(null);
    setZoom(RADAR_ZOOM_DEFAULT);
  };

  // ホイールで拡大縮小（ページのスクロールを止めるため passive: false で付ける）
  useEffect(() => {
    const node = mapNode;
    if (!node) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      stopForMove();
      setZoom((value) => clampZoom(value - event.deltaY * 0.0025));
    };
    node.addEventListener("wheel", onWheel, { passive: false });
    return () => node.removeEventListener("wheel", onWheel);
  }, [mapNode]);

  const isSelectedArea = (label: MapLabel) =>
    !!boundaries && !!areaRing && label.rings.includes(boundaries.rings.indexOf(areaRing));

  // 代表地点を待つ間に吹き出しを閉じた・別の市町村を選んだ・別の画面へ移り始めたら、天気は切り替えない（#1815）
  useEffect(() => {
    const cancel = () => openingRef.current?.abort();
    const onClick = (event: MouseEvent) => {
      if ((event.target as Element).closest("a[href]")) cancel();
    };
    document.addEventListener("click", onClick, true);
    window.addEventListener("popstate", cancel);
    return () => {
      document.removeEventListener("click", onClick, true);
      window.removeEventListener("popstate", cancel);
      cancel();
    };
  }, [tapped?.label]);

  // タップした市町村の天気へ切り替える。地名検索の代表地点を使い、引けなければ面の内側の地点にする
  const openWeather = async (label: MapLabel) => {
    if (!boundaries || locatingArea || opening || isSelectedArea(label)) return;
    setLocatingArea(true);
    // スケルトンを見せるため、全画面は先に閉じて先頭へ戻す（#1818）
    dialogRef.current?.close();
    document.querySelector("[data-weather-scroll]")?.scrollTo({ top: 0 });
    const controller = new AbortController();
    openingRef.current = controller;
    let preferred: { latitude: number; longitude: number } | null = null;
    // 政令市の区は検索で引けないので、区の内側の地点を使う
    if (!/市.+区$/.test(label.name)) {
      try {
        const query = new URLSearchParams({ prefecture: label.prefecture, city: label.name });
        const response = await fetch(`/api/weather/areas?${query}`, {
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(GEO_TIMEOUT_MS)]),
        });
        if (response.ok) preferred = await response.json();
      } catch (error) {
        if (!controller.signal.aborted) console.error("[aide-bot] 市町村の代表地点を取得できなかった", error);
      }
    }
    if (controller.signal.aborted) {
      setLocatingArea(false);
      return;
    }
    const point = weatherPointFor(boundaries, label, preferred);
    const date = new URLSearchParams(window.location.search).get("d") ?? undefined;
    startOpening(() => router.push(weatherHref({ name: label.name, ...point }, date)));
    setLocatingArea(false);
  };

  // 枠の中の位置（中心からのpx）を指したとき。同じ市町村をもう一度指したら天気を開く
  const tapAt = (dx: number, dy: number) => {
    if (!boundaries) return;
    const view = viewRef.current;
    const point = panCenter(view.latitude, view.longitude, view.zoom, -dx, -dy);
    const label = areaAt(boundaries, point.latitude, point.longitude);
    if (label && tapped?.label === label) void openWeather(label);
    else setTapped(label ? { label, ...point } : null);
  };

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || (event.target as HTMLElement).closest("button, [data-radar-callout]")) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointers.current.size === 1) gestureRef.current = { x: event.clientX, y: event.clientY, dragging: false };
    if (pointers.current.size === 2) {
      gestureRef.current = null;
      stopForMove();
      const [a, b] = [...pointers.current.values()];
      pinchRef.current = { distance: Math.hypot(a.x - b.x, a.y - b.y), zoom: viewRef.current.zoom };
    }
  };
  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const previous = pointers.current.get(event.pointerId);
    if (!previous) return;
    const gesture = gestureRef.current;
    if (gesture && !gesture.dragging) {
      // 指のわずかな揺れでは動かさない（動かすとタップにならない）
      if (Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) <= TAP_SLOP_PX) return;
      gesture.dragging = true;
    }
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointers.current.size >= 2 && pinchRef.current) {
      const [a, b] = [...pointers.current.values()];
      const distance = Math.hypot(a.x - b.x, a.y - b.y);
      if (pinchRef.current.distance > 0) {
        setZoom(clampZoom(pinchRef.current.zoom + Math.log2(distance / pinchRef.current.distance)));
      }
      return;
    }
    dragBy(event.clientX - previous.x, event.clientY - previous.y);
  };
  const onPointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    const gesture = gestureRef.current;
    if (gesture && !gesture.dragging && pointers.current.has(event.pointerId)) {
      const rect = event.currentTarget.getBoundingClientRect();
      tapAt(event.clientX - rect.left - rect.width / 2, event.clientY - rect.top - rect.height / 2);
    }
    onPointerEnd(event);
  };
  const onPointerEnd = (event: React.PointerEvent<HTMLDivElement>) => {
    gestureRef.current = null;
    pointers.current.delete(event.pointerId);
    pinchRef.current = null;
    // 2本指から1本が残ったときは、残った指の位置から動かし直す（ずれた差分で飛ばない）
  };
  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const arrows: Record<string, [number, number]> = {
      ArrowLeft: [KEY_PAN_PX, 0],
      ArrowRight: [-KEY_PAN_PX, 0],
      ArrowUp: [0, KEY_PAN_PX],
      ArrowDown: [0, -KEY_PAN_PX],
    };
    const arrow = arrows[event.key];
    // 中のボタンのEnter・Escは奪わない
    if (event.key === "Enter" && event.target === event.currentTarget) {
      event.preventDefault();
      tapAt(0, 0);
    } else if (event.key === "Escape" && tapped) {
      event.preventDefault();
      setTapped(null);
    } else if (arrow) {
      event.preventDefault();
      dragBy(arrow[0], arrow[1]);
    } else if (event.key === "+" || event.key === "=") {
      event.preventDefault();
      zoomBy(0.5);
    } else if (event.key === "-") {
      event.preventDefault();
      zoomBy(-0.5);
    }
  };

  // 選んだコマが出揃うまでは前のコマを出したままにする（切り替えのたびに雨雲が消えて点滅しないように）。
  const urlsOf = (frame: RadarFrame) => tiles.map((tile) => rainTileUrl(frame, tileZoom, tile));
  const isSettled = (frame: RadarFrame) => tiles.length > 0 && urlsOf(frame).every((url) => settled.has(url));
  if (current && shownTime !== current.validtime && isSettled(current)) {
    setShownTime(current.validtime);
  }

  // 再生は表示中のコマが出揃ってから次へ進む。
  const ready = !!current && shownTime === current.validtime;
  useEffect(() => {
    if (!playing || !ready || !frames) return;
    const timer = setTimeout(() => {
      setIndex((value) => (value + 1) % frames.length);
    }, FRAME_MS);
    return () => clearTimeout(timer);
  }, [playing, ready, frames, index]);

  const select = (next: number) => {
    if (!frames?.[next]) return;
    setIndex(next);
    setRequested((prev) => new Set(prev).add(frames[next].validtime));
  };

  const togglePlay = () => {
    if (!frames) return;
    if (!playing) setRequested(new Set(frames.map((frame) => frame.validtime)));
    setPlaying(!playing);
  };

  if (loadFailed) {
    return (
      <Section>
        <p role="status" className="rounded-[10px] bg-danger-surface px-3 py-2.5 leading-relaxed text-danger">
          雨雲を取得できませんでした。雨が降っているかは分かりません。
          <button
            type="button"
            onClick={() => {
              setLoadFailed(false);
              setRetry((value) => value + 1);
            }}
            className="ml-1 underline focus-visible:outline-2 focus-visible:outline-accent"
          >
            もう一度試す
          </button>
        </p>
      </Section>
    );
  }
  if (!frames || !current) {
    return (
      <Section>
        <p className="text-xs text-muted">雨雲を取得しています…</p>
      </Section>
    );
  }

  const nowIndex = frames.findIndex((frame) => frame.kind === "now");
  const lastIndex = frames.length - 1;
  const currentFailed = urlsOf(current).some((url) => failed.has(url));
  const layers = frames.filter((frame) => requested.has(frame.validtime));
  // 雷は、いま画面に出ている雨雲のコマに合わせた1コマだけを重ねる（#1499）
  const shownFrame = frames.find((frame) => frame.validtime === shownTime) ?? current;
  const thunderFrame = showThunder && thunderTimes ? thunderFrameFor(shownFrame, thunderTimes) : null;
  // 雷タイルはz8までしか中身が無いので、それより細かいズームでは粗いタイルを拡大する
  const thunderZoom = Math.min(tileZoom, THUNDER_TILE_ZOOM_MAX);
  const thunderMag = 2 ** (tileZoom - thunderZoom);
  const thunderTiles = tilesFor(centerLat, centerLon, thunderZoom, innerWidth / thunderMag, innerHeight / thunderMag);
  const thunderUrls = thunderFrame ? thunderTiles.map((tile) => thunderTileUrl(thunderFrame, thunderZoom, tile)) : [];
  const thunderTileFailed = thunderUrls.some((url) => thunderTilesFailed.has(url));
  const thunderOutOfRange = showThunder && !!thunderTimes && !thunderFrame;
  const markSettled = (url: string) => setSettled((prev) => (prev.has(url) ? prev : new Set(prev).add(url)));

  const callout = (() => {
    if (!tapped || size.width === 0) return null;
    const target = worldPx(tapped.latitude, tapped.longitude, zoom);
    const center = worldPx(centerLat, centerLon, zoom);
    const x = size.width / 2 + target.x - center.x;
    const y = size.height / 2 + target.y - center.y;
    if (x < 0 || x > size.width || y < 0 || y > size.height) return null;
    const half = Math.min(CALLOUT_HALF_PX, size.width / 2);
    // 指した点には重ねない（重なると、離した指がそのままボタンを押す端末がある）
    return { left: Math.min(Math.max(x, half), size.width - half), top: y, below: y < CALLOUT_HEIGHT_PX };
  })();

  const map = (
    <div
      ref={setMapNode}
      role="application"
      data-swipe-drawer-ignore
      aria-label="雨雲レーダーの地図。ドラッグか矢印キーで動かし、プラスとマイナスで拡大縮小できます。タップかEnterで市町村を選べます"
      tabIndex={0}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerEnd}
      onKeyDown={onKeyDown}
      className={cn(
        "relative w-full cursor-grab touch-none overflow-hidden bg-border active:cursor-grabbing focus-visible:outline-2 focus-visible:outline-accent",
        expanded
          ? "min-h-[12rem] flex-1 border-y border-border focus-visible:-outline-offset-2"
          : "aspect-[4/3] max-w-[512px] self-center rounded-[10px] border border-border",
      )}
    >
      <canvas ref={canvasRef} aria-hidden className="absolute inset-0 size-full" />
      <div
        className="absolute top-1/2 left-1/2"
        style={{
          width: innerWidth,
          height: innerHeight,
          transform: `translate(-50%, -50%) scale(${scale})`,
        }}
      >
        {layers.map((frame) => (
          <div
            key={frame.validtime}
            className="absolute inset-0 opacity-0 data-[shown=true]:opacity-80"
            data-shown={frame.validtime === shownTime}
          >
            {tiles.map((tile) => {
              const url = rainTileUrl(frame, tileZoom, tile);
              return (
                <TileImage
                  key={url}
                  src={url}
                  tile={tile}
                  onDone={() => markSettled(url)}
                  onFailed={() => setFailed((prev) => new Set(prev).add(url))}
                />
              );
            })}
          </div>
        ))}
      </div>
      {thunderFrame && (
        <div
          className="pointer-events-none absolute top-1/2 left-1/2"
          style={{
            width: innerWidth / thunderMag,
            height: innerHeight / thunderMag,
            transform: `translate(-50%, -50%) scale(${scale * thunderMag})`,
          }}
        >
          {thunderTiles.map((tile, i) => (
            <TileImage
              key={thunderUrls[i]}
              src={thunderUrls[i]}
              tile={tile}
              onDone={() => {}}
              onFailed={() => setThunderTilesFailed((prev) => new Set(prev).add(thunderUrls[i]))}
            />
          ))}
        </div>
      )}
      <canvas ref={areaCanvasRef} aria-hidden className="pointer-events-none absolute inset-0 size-full" />
      {expanded && <canvas ref={labelCanvasRef} aria-hidden className="pointer-events-none absolute inset-0 size-full" />}
      {areaRing && <span className="sr-only">{centerLabel}</span>}
      {markerVisible && !areaRing && (
        <span
          aria-label={centerLabel}
          className="absolute top-1/2 left-1/2 size-3.5 rounded-full border-[2.5px] border-white bg-accent shadow-[0_0_0_1px_rgba(0,0,0,0.25),0_1px_4px_rgba(0,0,0,0.4)]"
          style={{ transform: `translate(calc(-50% + ${markerOffset.x}px), calc(-50% + ${markerOffset.y}px))` }}
        />
      )}
      {hereVisible && hereOffset && (
        <span
          aria-label="現在地"
          className="absolute top-1/2 left-1/2 size-3.5 rounded-full border-[2.5px] border-white bg-[#3b82f6] shadow-[0_0_0_5px_rgba(59,130,246,0.25),0_1px_4px_rgba(0,0,0,0.4)]"
          style={{ transform: `translate(calc(-50% + ${hereOffset.x}px), calc(-50% + ${hereOffset.y}px))` }}
        />
      )}
      <span
        className={cn(
          "absolute top-2 left-2 rounded-lg px-2 py-0.5 text-xs font-bold tabular-nums text-white",
          current.kind === "forecast" ? "bg-[#c8503c]/90" : "bg-slate-900/80",
        )}
      >
        {frameLabel(current)}
      </span>
      <span className="absolute top-2 right-2 rounded-lg bg-slate-900/80 px-2 py-0.5 text-xs tabular-nums text-white">
        {scaleLabel(viewWidthKm(centerLat, zoom, size.width))}
      </span>
      <button
        type="button"
        onClick={() => locate(true)}
        disabled={locating}
        className="absolute top-10 left-2 inline-flex h-8 items-center gap-1 rounded-[10px] bg-white/95 px-2.5 text-xs font-semibold text-slate-700 shadow-[0_1px_3px_rgba(0,0,0,0.25)] disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-accent"
      >
        <LocateFixed className="size-3.5" aria-hidden="true" />
        {locating ? "取得中…" : "現在地"}
      </button>
      {!expanded && (
        <button
          ref={expandButtonRef}
          type="button"
          onClick={() => changeExpanded(true)}
          aria-haspopup="dialog"
          className="absolute top-10 right-2 inline-flex h-8 items-center gap-1 rounded-[10px] bg-white/95 px-2.5 text-xs font-semibold text-slate-700 shadow-[0_1px_3px_rgba(0,0,0,0.25)] focus-visible:outline-2 focus-visible:outline-accent"
        >
          <Maximize2 className="size-3.5" aria-hidden="true" />
          大きく表示
        </button>
      )}
      {moved && (
        <button
          type="button"
          onClick={resetView}
          className="absolute bottom-2 left-2 inline-flex h-9 items-center gap-1 rounded-[10px] bg-white/95 px-3 text-[0.8125rem] font-semibold text-slate-700 shadow-[0_1px_3px_rgba(0,0,0,0.25)] focus-visible:outline-2 focus-visible:outline-accent"
        >
          <Crosshair className="size-3.5" aria-hidden="true" />
          選択地点へ戻す
        </button>
      )}
      <div className="absolute right-2 bottom-2 flex flex-col gap-1.5">
        {(
          [
            [0.5, "拡大", Plus, zoom >= RADAR_ZOOM_MAX],
            [-0.5, "縮小", Minus, zoom <= RADAR_ZOOM_MIN],
          ] as const
        ).map(([delta, label, Icon, disabled]) => (
          <button
            key={label}
            type="button"
            aria-label={label}
            disabled={disabled}
            onClick={() => zoomBy(delta)}
            className="grid size-11 place-items-center rounded-[10px] bg-white/95 text-slate-700 shadow-[0_1px_3px_rgba(0,0,0,0.25)] disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-accent"
          >
            <Icon className="size-5" aria-hidden="true" />
          </button>
        ))}
      </div>
      {tapped && callout && (
        <div
          data-radar-callout
          role="status"
          className={cn(
            "absolute flex w-max max-w-[240px] -translate-x-1/2 cursor-auto items-center gap-1.5 rounded-xl border-[1.5px] border-[#2563eb] bg-white py-1.5 pr-1 pl-3 text-slate-800 shadow-[0_4px_14px_rgba(0,0,0,0.25)]",
            callout.below ? "translate-y-3" : "-translate-y-[calc(100%+0.75rem)]",
          )}
          style={{ left: callout.left, top: callout.top }}
        >
          <span className="min-w-0 leading-tight">
            <span className="block text-[0.6875rem] text-slate-500">{tapped.label.prefecture}</span>
            <b className="block truncate text-[0.875rem]">{tapped.label.name}</b>
          </span>
          {isSelectedArea(tapped.label) ? (
            <span className="shrink-0 text-xs text-slate-500">表示中</span>
          ) : (
            <button
              type="button"
              onClick={() => void openWeather(tapped.label)}
              disabled={locatingArea || opening}
              className="h-9 shrink-0 rounded-lg bg-[#2563eb] px-2.5 text-xs font-bold text-white disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2563eb]"
            >
              {locatingArea || opening ? "読み込み中…" : "天気を見る ›"}
            </button>
          )}
          <button
            type="button"
            aria-label="市町村の表示を閉じる"
            onClick={() => setTapped(null)}
            className="grid size-8 shrink-0 place-items-center rounded-lg text-slate-500 focus-visible:outline-2 focus-visible:outline-[#2563eb]"
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
  const controls = (
    <>
      {locateError && (
        <p role="status" className="text-xs text-danger">
          {locateError}
        </p>
      )}
      {baseFailed && (
        <p role="status" className="text-[0.75rem] text-danger">
          背景の地図を読み込めませんでした。雨雲だけを表示しています。
        </p>
      )}

      <div className="flex items-center gap-2.5">
        <button
          type="button"
          onClick={togglePlay}
          aria-label={playing ? "停止" : "再生"}
          className="grid size-9 shrink-0 place-items-center rounded-full border border-border bg-surface text-foreground hover:bg-rail-active focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          {playing ? <Pause className="size-3.5" aria-hidden="true" /> : <Play className="size-3.5" aria-hidden="true" />}
        </button>
        <div className="min-w-0 flex-1">
          <input
            type="range"
            min={0}
            max={lastIndex}
            step={1}
            value={index}
            aria-label="表示する時刻"
            aria-valuetext={frameLabel(current)}
            onChange={(event) => {
              setPlaying(false);
              select(Number(event.target.value));
            }}
            className="block h-[22px] w-full accent-accent"
          />
          <div className="relative h-4 text-[0.65625rem] text-muted">
            {nowIndex > 0 && <span className="absolute left-0">1時間前</span>}
            <span
              className="absolute -translate-x-1/2 font-bold text-accent"
              style={{ left: `${lastIndex === 0 ? 100 : (nowIndex / lastIndex) * 100}%` }}
            >
              今
            </span>
            {nowIndex < lastIndex && (
              <span className="absolute right-0">{Math.max(1, hoursAfter(frames[nowIndex], frames[lastIndex]))}時間後</span>
            )}
          </div>
        </div>
      </div>

      {showThunder && thunderLoadFailed && (
        <p role="status" className="text-xs text-danger">
          雷を取得できませんでした。雷が無いとは限りません。
        </p>
      )}
      {showThunder && thunderTileFailed && (
        <p role="status" className="text-xs text-danger">
          この時刻の雷を一部取得できませんでした。雷が無いとは限りません。
        </p>
      )}
      {thunderOutOfRange && (
        <p role="status" className="text-xs text-danger">
          雷の予報は1時間先までです。この時刻の雷は表示していません。
        </p>
      )}
      {currentFailed && (
        <p role="status" className="text-xs text-danger">
          この時刻の雨雲を一部取得できませんでした。雨雲が無いとは限りません。
        </p>
      )}
      {hasForecast && !hasLongRange && (
        <p className="text-xs text-danger">1時間より先の予報を取得できなかったので、1時間先までを出しています。</p>
      )}
      {!hasForecast && <p className="text-xs text-danger">予報を取得できなかったので、今までの実況だけを出しています。</p>}

      <div className="flex flex-wrap items-center gap-x-[3px] gap-y-0.5 text-[0.65625rem] text-muted">
        <span className="mr-0.5">mm/h</span>
        {LEGEND.map((item) => (
          <span key={item.label} className="ml-1 inline-flex items-center gap-[3px]">
            <i className="inline-block h-[9px] w-3.5 rounded-[2px]" style={{ background: item.color }} aria-hidden="true" />
            {item.label}
          </span>
        ))}
      </div>
      {expanded && showThunder && (
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[0.65625rem] text-muted">
          <span>雷の活動度</span>
          {THUNDER_LEGEND.map((item) => (
            <span key={item.label} className="inline-flex items-center gap-[3px]">
              <i
                className="inline-block size-3 rounded-full border border-slate-400"
                style={{ background: item.color }}
                aria-hidden="true"
              />
              {item.label}
            </span>
          ))}
        </div>
      )}
      <p className="text-[0.6875rem] text-muted">雨雲: 気象庁 高解像度降水ナウキャスト・降水短時間予報（1時間より先）{expanded && showThunder ? "・雷ナウキャスト" : ""}／地図: 国土交通省 国土数値情報（行政区域）を加工して作成</p>
    </>
  );

  return (
    <Section>
      {expanded ? (
        <>
          <div style={{ height: heldHeight }} />
          <dialog
            ref={dialogRef}
            aria-label={`雨雲レーダー（${centerLabel}）`}
            data-swipe-drawer-ignore
            tabIndex={-1}
            onClose={() => changeExpanded(false)}
            className="fixed inset-0 m-0 h-dvh max-h-none w-full max-w-none overflow-hidden border-0 bg-surface p-0 text-foreground outline-none backdrop:bg-black/55 md:m-auto md:h-[min(860px,calc(100dvh-3rem))] md:w-[min(1120px,calc(100vw-3rem))] md:rounded-[18px] md:border md:border-border"
          >
            <div className="flex h-full flex-col overflow-y-auto">
              <div className="flex shrink-0 items-center justify-between gap-2 border-b border-transparent px-4 pt-[calc(env(safe-area-inset-top)+0.5rem)] pb-2 md:pt-2">
                <div className="flex min-w-0 items-baseline gap-2">
                  <h2 className="shrink-0 text-[0.9375rem] font-bold">雨雲レーダー</h2>
                  <span className="truncate text-xs text-muted">{centerLabel}</span>
                </div>
                <button
                  type="button"
                  onClick={() => dialogRef.current?.close()}
                  aria-label="閉じる"
                  className="grid size-11 shrink-0 place-items-center rounded-xl border border-border hover:bg-rail-active focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                >
                  <X className="size-5" aria-hidden="true" />
                </button>
              </div>
              <div className="flex shrink-0 gap-1.5 px-4 pb-2" role="group" aria-label="重ねて表示するもの">
                <span className="inline-flex h-8 items-center gap-1 rounded-full border border-accent bg-accent px-3 text-xs font-semibold text-on-accent">
                  <CloudRain className="size-3.5" aria-hidden="true" />
                  雨雲
                </span>
                <button
                  type="button"
                  aria-pressed={showThunder}
                  onClick={() => setShowThunder((value) => !value)}
                  className={cn(
                    "inline-flex h-8 items-center gap-1 rounded-full border px-3 text-xs font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
                    showThunder ? "border-accent bg-accent text-on-accent" : "border-border bg-surface text-foreground hover:bg-rail-active",
                  )}
                >
                  <Zap className="size-3.5" aria-hidden="true" />
                  雷
                </button>
              </div>
              {map}
              <div className="flex shrink-0 flex-col gap-[7px] px-4 pt-2.5 pb-[calc(0.75rem+var(--app-bottom-inset))]">{controls}</div>
            </div>
          </dialog>
        </>
      ) : (
        <div ref={inlineRef} className="flex flex-col gap-[7px]">
          {map}
          {controls}
        </div>
      )}
    </Section>
  );
}

function Section({ children }: { children: React.ReactNode }) {
  return (
    <div className="mt-2 flex flex-col gap-[7px] border-t border-border pt-2.5">
      <h4 className="flex justify-between gap-2 text-xs font-bold tracking-[0.06em] text-muted">
        雨雲レーダー <span className="font-normal tracking-normal">周辺の降り方</span>
      </h4>
      {children}
    </div>
  );
}
