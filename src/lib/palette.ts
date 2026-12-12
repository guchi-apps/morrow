/**
 * 配色（#1634）。色の値は `src/app/globals.css` の「配色」の節が持つ（ここと揃える。`test/palette.test.ts`）。
 * 選んだ配色は端末ごとのCookieに持つ。クライアントからもimportするので、サーバー専用のものを持ち込まない。
 */
export const PALETTES = [
  { id: "coral", label: "コーラル" },
  { id: "ocean", label: "オーシャン" },
  { id: "forest", label: "フォレスト" },
  { id: "plum", label: "プラム" },
] as const;

export type PaletteId = (typeof PALETTES)[number]["id"];

export const DEFAULT_PALETTE: PaletteId = "coral";

export const PALETTE_COOKIE = "aide-bot-palette";

export function isPaletteId(value: unknown): value is PaletteId {
  return PALETTES.some((palette) => palette.id === value);
}

/** Cookieの値は書き換えられるので、知らない名前は既定へ落とす。 */
export function resolvePalette(value: unknown): PaletteId {
  return isPaletteId(value) ? value : DEFAULT_PALETTE;
}
