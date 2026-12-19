"use client";

import { useEffect, useRef, useState } from "react";

import { loadGoogleMaps, onMapsAuthFailure, type GoogleMap, type GoogleMarker } from "@/components/places/google-maps";
import type { Place, Point } from "@/lib/places/core";

/**
 * 「近くのお店」カードの地図（#1769）。Maps JavaScript APIで現在地と番号つきのピンを出す。
 * 読み込めない・鍵が断られた回は地図の場所にその旨を出し、一覧はそのまま使える。
 */

const MAP_HEIGHT = 200;
const PADDING = 36;
const MAX_ZOOM = 17;

function latLng(point: Point) {
  return { lat: point.latitude, lng: point.longitude };
}

export function PlacesMap({
  mapKey,
  origin,
  places,
  selected,
  onSelect,
}: {
  mapKey: string;
  origin: Point;
  places: Place[];
  selected: string;
  onSelect: (id: string) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [map, setMap] = useState<GoogleMap | null>(null);
  const [failed, setFailed] = useState(false);
  const markers = useRef(new Map<string, GoogleMarker>());

  useEffect(() => onMapsAuthFailure(() => setFailed(true)), []);

  useEffect(() => {
    let alive = true;
    loadGoogleMaps(mapKey).then(
      (maps) => {
        if (!alive || !box.current) return;
        setMap(
          new maps.Map(box.current, {
            center: latLng(origin),
            zoom: 15,
            maxZoom: MAX_ZOOM,
            disableDefaultUI: true,
            zoomControl: true,
            clickableIcons: false,
            // 1本指はチャットの縦スクロールに残し、地図は2本指で動かす
            gestureHandling: "cooperative",
          }),
        );
      },
      () => alive && setFailed(true),
    );
    return () => {
      alive = false;
    };
    // 地図は作り直さない（中心はピンに合わせて下で決める）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapKey]);

  useEffect(() => {
    const maps = window.google?.maps;
    if (!map || !maps) return;
    const here = new maps.Marker({
      map,
      position: latLng(origin),
      title: "現在地",
      clickable: false,
      icon: { path: maps.SymbolPath.CIRCLE, scale: 7, fillColor: "#1a73e8", fillOpacity: 1, strokeColor: "#fff", strokeWeight: 3 },
    });
    const bounds = new maps.LatLngBounds();
    bounds.extend(latLng(origin));
    const made = markers.current;
    for (const place of places) {
      const marker = new maps.Marker({ map, position: latLng(place), title: place.name });
      marker.addListener("click", () => onSelect(place.id));
      made.set(place.id, marker);
      bounds.extend(latLng(place));
    }
    map.fitBounds(bounds, PADDING);
    return () => {
      here.setMap(null);
      made.forEach((marker) => marker.setMap(null));
      made.clear();
    };
    // `places` は描き直しのたびに同じ配列なので、選び直しではピンを作り直さない
  }, [map, origin, places, onSelect]);

  useEffect(() => {
    const maps = window.google?.maps;
    if (!map || !maps) return;
    places.forEach((place, index) => {
      const marker = markers.current.get(place.id);
      const active = place.id === selected;
      marker?.setIcon({
        path: maps.SymbolPath.CIRCLE,
        scale: active ? 15 : 12,
        fillColor: active ? "#d9480f" : "#2563ad",
        fillOpacity: 1,
        strokeColor: "#fff",
        strokeWeight: 2,
      });
      marker?.setLabel({ text: String(index + 1), color: "#fff", fontSize: "12px", fontWeight: "bold" });
      marker?.setZIndex(active ? 100 : places.length - index);
    });
  }, [map, origin, places, selected, onSelect]);

  if (failed) return <p className="border-t border-border px-3.5 py-3 text-xs text-muted">地図を表示できませんでした。</p>;
  return <div ref={box} data-swipe-drawer-ignore className="bg-[#eef0ea]" style={{ height: MAP_HEIGHT }} />;
}
