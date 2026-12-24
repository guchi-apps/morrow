"use client";

import { MapPin } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { locateOnce } from "@/lib/geolocation";
import {
  PLACES_SHOWN,
  directionsUrl,
  distanceLabel,
  fitMap,
  nearest,
  placesLabel,
  placesRadius,
  roundForSearch,
  worldPixel,
  type Place,
  type PlacesQuery,
  type Point,
} from "@/lib/places/core";
import { tilesFor } from "@/lib/weather/radar";

/**
 * 「近くのお店」カード（#1739）。表示した時点で現在地を1回だけ取り、`/api/places/nearby` で探して、
 * 地理院タイルの地図にピンを立てる。並びは近い順（距離は画面が持つ丸めていない位置から測る）。
 * 位置・結果は保存しない（再読み込みでカードごと消える）。
 */

const MAP_HEIGHT = 200;
const TILE_URL = "https://cyberjapandata.gsi.go.jp/xyz/pale";
const BUTTON = "min-h-11 rounded-xl border border-border px-4 py-1.5 text-sm";

type Shop = Place & { distanceM: number };
type State =
  | { state: "locating" | "searching"; home: boolean }
  | { state: "done"; home: boolean; origin: Point; places: Shop[] }
  | { state: "no_location"; reason: "denied" | "failed" | "unsupported" }
  | { state: "no_home" }
  | { state: "failed"; home: boolean };

const LOCATION_ERRORS = {
  denied: "位置情報が許可されていないため、探せませんでした。",
  failed: "現在地を取得できなかったため、探せませんでした。",
  unsupported: "この端末では現在地を使えないため、探せませんでした。",
};

async function find(query: PlacesQuery, home: boolean, report: (state: State) => void): Promise<void> {
  report({ state: home ? "searching" : "locating", home });
  let here: Point | null = null;
  if (!home) {
    const located = await locateOnce({ timeoutMs: 15_000 });
    if (located.status !== "ok") return report({ state: "no_location", reason: located.status });
    here = { latitude: located.latitude, longitude: located.longitude };
    report({ state: "searching", home });
  }
  try {
    const response = await fetch("/api/places/nearby", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...query, ...(here ? roundForSearch(here) : { home: true }) }),
    });
    if (response.status === 404) return report({ state: "no_home" });
    if (!response.ok) return report({ state: "failed", home });
    const body = (await response.json()) as { origin: Point; places: Place[] };
    const origin = here ?? body.origin;
    report({ state: "done", home, origin, places: nearest(body.places, origin, PLACES_SHOWN) });
  } catch {
    report({ state: "failed", home });
  }
}

function PlacesMap({
  origin,
  places,
  selected,
  onSelect,
}: {
  origin: Point;
  places: Shop[];
  selected: string;
  onSelect: (id: string) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);

  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setWidth(element.clientWidth));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const { zoom, center } = fitMap([origin, ...places], width || 320, MAP_HEIGHT);
  // タイルの置き方（`tilesFor`）と同じ丸めで枠の左上を決める
  const middle = worldPixel(center, zoom);
  const left = Math.round(middle.x - width / 2);
  const top = Math.round(middle.y - MAP_HEIGHT / 2);
  const at = (point: Point) => {
    const pixel = worldPixel(point, zoom);
    return { left: pixel.x - left, top: pixel.y - top };
  };

  return (
    <div ref={box} className="relative overflow-hidden bg-[#eef0ea]" style={{ height: MAP_HEIGHT }}>
      {tilesFor(center.latitude, center.longitude, zoom, width, MAP_HEIGHT).map((tile) => (
        // eslint-disable-next-line @next/next/no-img-element -- 外部の地図タイル。最適化の対象にしない
        <img
          key={`${zoom}/${tile.x}/${tile.y}`}
          src={`${TILE_URL}/${zoom}/${tile.x}/${tile.y}.png`}
          alt=""
          referrerPolicy="no-referrer"
          className="pointer-events-none absolute size-64 max-w-none"
          style={{ left: tile.left, top: tile.top }}
        />
      ))}
      {width > 0 ? (
        <>
          <span
            aria-label="現在地"
            className="absolute size-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-[3px] border-white bg-[#1a73e8] shadow-[0_0_0_8px_#1a73e833]"
            style={at(origin)}
          />
          {places.map((place, index) => (
            <button
              key={place.id}
              type="button"
              aria-label={`${index + 1}番 ${place.name}`}
              aria-pressed={place.id === selected}
              onClick={() => onSelect(place.id)}
              className={`absolute flex -translate-x-1/2 -translate-y-full items-center justify-center rounded-full border-2 border-white text-xs font-bold text-white shadow ${
                place.id === selected ? "z-10 size-9 bg-[#d9480f]" : "size-7 bg-[#2563ad]"
              }`}
              style={at(place)}
            >
              {index + 1}
            </button>
          ))}
        </>
      ) : null}
      <a
        href="https://maps.gsi.go.jp/development/ichiran.html"
        target="_blank"
        rel="noopener noreferrer"
        className="absolute bottom-0.5 right-1 rounded bg-white/85 px-1 text-[10px] text-neutral-600"
      >
        地理院タイル
      </a>
    </div>
  );
}

export function PlacesCard({ query }: { query: PlacesQuery }) {
  const [view, setView] = useState<State>({ state: "locating", home: false });
  const [selected, setSelected] = useState("");
  const { category, keyword } = query;
  /** 古い検索の結果で上書きしないための番号。 */
  const run = useRef(0);

  const search = useCallback(
    (home: boolean) => {
      const current = ++run.current;
      setSelected("");
      void find({ category, keyword }, home, (state) => {
        if (run.current === current) setView(state);
      });
    },
    [category, keyword],
  );

  useEffect(() => {
    void Promise.resolve().then(() => search(false));
  }, [search]);

  const label = placesLabel(query);
  const radius = placesRadius(query);
  const range = radius >= 1000 ? `${radius / 1000}km` : `${radius}m`;
  const pending = view.state === "locating" || view.state === "searching";
  const places = view.state === "done" ? view.places : [];
  const active = selected || places[0]?.id || "";

  return (
    <div
      className="w-full overflow-hidden rounded-2xl border border-border bg-surface"
      data-snapshot-pending={pending ? "" : undefined}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 px-3.5 py-2.5">
        <p className="flex items-center gap-1.5 text-sm font-semibold">
          <MapPin className="size-4 text-accent" aria-hidden />
          {view.state === "done" && view.home ? "自宅の近くの" : "近くの"}
          {label}
          {places.length > 0 ? ` ${places.length}件` : ""}
        </p>
        <p className="text-xs text-muted">{range}以内で近い順</p>
      </div>

      {view.state === "done" && places.length > 0 ? (
        <>
          <PlacesMap origin={view.origin} places={places} selected={active} onSelect={setSelected} />
          <ul>
            {places.map((place, index) => (
              <li
                key={place.id}
                className={`flex items-center gap-2.5 border-t border-border px-3.5 py-2 ${place.id === active ? "bg-accent-surface" : ""}`}
              >
                <button type="button" onClick={() => setSelected(place.id)} className="flex min-w-0 flex-1 gap-2.5 text-left">
                  <span
                    className={`mt-0.5 flex size-5.5 shrink-0 items-center justify-center rounded-full text-xs font-bold text-white ${
                      place.id === active ? "bg-[#d9480f]" : "bg-[#2563ad]"
                    }`}
                  >
                    {index + 1}
                  </span>
                  <span className="min-w-0">
                    <span className="block break-words text-sm font-semibold">{place.name}</span>
                    <span className="block text-xs text-muted">
                      <span className="mr-3">{place.kind}</span>
                      <span>{distanceLabel(place.distanceM)}</span>
                    </span>
                    <span className="block break-words text-xs text-muted">{place.hours ?? "営業時間の登録なし"}</span>
                  </span>
                </button>
                <a
                  href={directionsUrl(place)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="shrink-0 rounded-full border border-accent px-3 py-1.5 text-xs text-accent"
                >
                  地図で開く
                </a>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <div className="border-t border-border px-3.5 py-3 text-sm">
          {view.state === "locating" ? <p>現在地を確認しています…</p> : null}
          {view.state === "searching" ? (
            <p>
              {label}を探しています…
              <span className="block text-xs text-muted">数十秒かかることがあります</span>
            </p>
          ) : null}
          {view.state === "done" ? <p>{range}以内に、登録されたお店が見つかりませんでした。</p> : null}
          {view.state === "no_location" ? <p>{LOCATION_ERRORS[view.reason]}</p> : null}
          {view.state === "no_home" ? <p>自宅の場所が分からないため、探せませんでした。</p> : null}
          {view.state === "failed" ? <p className="text-danger">お店の情報を取得できませんでした。</p> : null}
          <div className="flex flex-wrap gap-2 empty:hidden [&:has(button)]:mt-2">
            {view.state === "no_location" ? (
              <button type="button" className={BUTTON} onClick={() => search(true)}>
                自宅の周辺で探す
              </button>
            ) : null}
            {view.state === "failed" ? (
              <button type="button" className={BUTTON} onClick={() => search(view.home)}>
                もう一度探す
              </button>
            ) : null}
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-3.5 py-2 text-[11px] text-muted">
        <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">
          © OpenStreetMap contributors
        </a>
        {view.state === "done" || view.state === "no_location" ? (
          <button type="button" className="min-h-8 text-xs text-accent" onClick={() => search(false)}>
            {view.state === "done" && view.home ? "現在地で探す" : "もう一度探す"}
          </button>
        ) : null}
      </div>
    </div>
  );
}
