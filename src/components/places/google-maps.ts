/**
 * Maps JavaScript APIの読み込み（#1769）。依存パッケージは足さず、使う分だけ型を書く。
 */

type LatLng = { lat: number; lng: number };
export type GoogleMap = { fitBounds(bounds: unknown, padding?: number): void };
export type GoogleMarker = {
  setMap(map: GoogleMap | null): void;
  setIcon(icon: unknown): void;
  setLabel(label: unknown): void;
  setZIndex(value: number): void;
  addListener(event: "click", handler: () => void): void;
};
type GoogleMaps = {
  Map: new (element: HTMLElement, options: Record<string, unknown>) => GoogleMap;
  Marker: new (options: { map: GoogleMap; position: LatLng } & Record<string, unknown>) => GoogleMarker;
  LatLngBounds: new () => { extend(point: LatLng): void };
  SymbolPath: { CIRCLE: unknown };
};

declare global {
  interface Window {
    google?: { maps?: GoogleMaps };
    morrowMapsReady?: () => void;
    gm_authFailure?: () => void;
  }
}

let loading: Promise<GoogleMaps> | null = null;
let authFailed = false;
const authListeners = new Set<() => void>();

/** 鍵・リファラ・上限で断られた回を知らせる（Googleは `gm_authFailure` で呼ぶ）。戻り値で解除する。 */
export function onMapsAuthFailure(listener: () => void): () => void {
  authListeners.add(listener);
  if (authFailed) listener();
  return () => authListeners.delete(listener);
}

export function loadGoogleMaps(key: string): Promise<GoogleMaps> {
  loading ??= new Promise<GoogleMaps>((resolve, reject) => {
    window.gm_authFailure = () => {
      authFailed = true;
      authListeners.forEach((listener) => listener());
    };
    window.morrowMapsReady = () => (window.google?.maps ? resolve(window.google.maps) : reject(new Error("maps")));
    const script = document.createElement("script");
    const params = new URLSearchParams({ key, language: "ja", region: "JP", callback: "morrowMapsReady" });
    script.src = `https://maps.googleapis.com/maps/api/js?${params}`;
    script.async = true;
    script.onerror = () => {
      // 次に出すカードで読み込み直せるようにする
      loading = null;
      script.remove();
      reject(new Error("maps"));
    };
    document.head.append(script);
  });
  return loading;
}
