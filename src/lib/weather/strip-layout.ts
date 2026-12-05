/** 1時間ごとの帯の1列の幅（px。#1109）。スマホ幅で項目名の列を除いて9時間が収まる幅。帯・要約・「今」へのスクロールが共有する。 */
export const STRIP_COLUMN_W = 36;

/** 帯の左端に固定する項目名の列の幅（px。#1456）。スクロール位置の計算ではこのぶんが隠れる。 */
export const STRIP_LABEL_W = 36;

export type StripBand<T> = { start: number; span: number; cell: T };

/**
 * 帯の上段のまとまり。隣り合う列のうち、**同じ日付で** `keyOf` が同じものを1本にする。
 * 日付をまたいではつなげない（#1242。自宅の23時と翌0時が1本になると、日の境目が読めない）。
 */
export function stripBands<T extends { date: string }>(cells: T[], keyOf: (cell: T) => string): StripBand<T>[] {
  const bands: StripBand<T>[] = [];
  cells.forEach((cell, index) => {
    const last = bands.at(-1);
    if (last && last.cell.date === cell.date && keyOf(last.cell) === keyOf(cell)) last.span += 1;
    else bands.push({ start: index, span: 1, cell });
  });
  return bands;
}
