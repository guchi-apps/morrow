"use client";

import { MapPin } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { PlacesMap } from "@/components/places/places-map";
import { locateOnce } from "@/lib/geolocation";
import {
  PLACES_SHOWN,
  directionsUrl,
  distanceLabel,
  nearest,
  placesLabel,
  placesRadius,
  roundForSearch,
  type Place,
  type PlacesQuery,
  type Point,
} from "@/lib/places/core";

/**
 * 「近くのお店」カード（#1739）。表示した時点で現在地を1回だけ取り、`/api/places/nearby` で探して、
 * Googleの地図にピンを立てる（Places APIの結果はGoogle以外の地図に出せない。#1769）。
 * 並びは近い順（距離は画面が持つ丸めていない位置から測る）。
 * 位置・結果は保存しない（再読み込みでカードごと消える。iOSの殻の控えにも入れない）。
 */

const BUTTON = "min-h-11 rounded-xl border border-border px-4 py-1.5 text-sm";

type Shop = Place & { distanceM: number };
type State =
  | { state: "locating" | "searching"; home: boolean }
  | { state: "done"; home: boolean; origin: Point; places: Shop[]; mapKey: string | null }
  | { state: "no_location"; reason: "denied" | "failed" | "unsupported" }
  | { state: "no_home" }
  | { state: "failed" | "limited"; home: boolean };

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
    if (response.status === 429) return report({ state: "limited", home });
    if (!response.ok) return report({ state: "failed", home });
    const body = (await response.json()) as { origin: Point; places: Place[]; mapKey: string | null };
    const origin = here ?? body.origin;
    report({ state: "done", home, origin, places: nearest(body.places, origin, PLACES_SHOWN), mapKey: body.mapKey });
  } catch {
    report({ state: "failed", home });
  }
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
  const mapKey = view.state === "done" ? view.mapKey : null;
  const attributions = [...new Map(places.flatMap((place) => place.attributions).map((a) => [a.provider, a])).values()];

  return (
    <div
      className="w-full overflow-hidden rounded-2xl border border-border bg-surface"
      // Googleの結果は保存できないので、出している間もiOSの殻に画面を控えさせない
      data-snapshot-pending={pending || places.length > 0 ? "" : undefined}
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
          {mapKey ? (
            <PlacesMap mapKey={mapKey} origin={view.origin} places={places} selected={active} onSelect={setSelected} />
          ) : null}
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
                    <span className="block break-words text-xs text-muted">{place.hours ?? "営業時間の情報なし"}</span>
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
            </p>
          ) : null}
          {view.state === "done" ? <p>{range}以内に、お店が見つかりませんでした。</p> : null}
          {view.state === "no_location" ? <p>{LOCATION_ERRORS[view.reason]}</p> : null}
          {view.state === "no_home" ? <p>自宅の場所が分からないため、探せませんでした。</p> : null}
          {view.state === "failed" ? <p className="text-danger">お店の情報を取得できませんでした。</p> : null}
          {view.state === "limited" ? <p>短い間に何度も探したため、少し待ってからもう一度お試しください。</p> : null}
          <div className="flex flex-wrap gap-2 empty:hidden [&:has(button)]:mt-2">
            {view.state === "no_location" ? (
              <button type="button" className={BUTTON} onClick={() => search(true)}>
                自宅の周辺で探す
              </button>
            ) : null}
            {view.state === "failed" || view.state === "limited" ? (
              <button type="button" className={BUTTON} onClick={() => search(view.home)}>
                もう一度探す
              </button>
            ) : null}
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-3.5 py-2 text-[11px] text-muted">
        <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <span translate="no" className="text-xs">
            Google Maps
          </span>
          {attributions.map(({ provider, providerUri }) =>
            providerUri ? (
              <a key={provider} href={providerUri} target="_blank" rel="noopener noreferrer">
                {provider}
              </a>
            ) : (
              <span key={provider}>{provider}</span>
            ),
          )}
          <a href="https://maps.google.com/help/terms_maps/" target="_blank" rel="noopener noreferrer" className="underline">
            利用規約
          </a>
          <a href="https://policies.google.com/privacy" target="_blank" rel="noopener noreferrer" className="underline">
            プライバシー
          </a>
        </p>
        {view.state === "done" || view.state === "no_location" ? (
          <button type="button" className="min-h-8 text-xs text-accent" onClick={() => search(false)}>
            {view.state === "done" && view.home ? "現在地で探す" : "もう一度探す"}
          </button>
        ) : null}
      </div>
    </div>
  );
}
