import type { DrawingAnchor, SheetGeometry } from "../../domain/diff";

/**
 * Excel の生データ（行高・列幅・EMU オフセット）からピクセル座標を出す純関数群。
 *
 * **方針**: ビューアのグリッドのセル寸法には合わせない。グリッドは行高を固定値、
 * 列幅を独自の可変値で描いていて実際の Excel と一致していないので、そちらに
 * 合わせても正しくならない。図形/画像は Excel が持っている値だけで自己完結した
 * 座標系を作り、その中で正しい大きさ・相対位置になるようにする。
 *
 * 単位の出典:
 * - 列幅は「標準フォントの最大数字幅（MDW）を 1 とした文字数」。Calibri 11 / 96DPI で
 *   MDW = 7px、セルの内側余白などで +5px。既定 8.43 文字がちょうど 64px になる
 *   （8.43 * 7 + 5 = 64.01）ことで検算できる。
 * - 行高はポイント。96DPI では 1pt = 4/3 px（既定 15pt = 20px）。
 * - EMU は 1 インチ = 914400 EMU。96DPI では 1px = 9525 EMU。
 */

/** 標準フォント（Calibri 11 / 96DPI）の最大数字幅。 */
const MAX_DIGIT_WIDTH = 7;
/** セル幅に加算される余白（グリッド線 + パディング相当）。 */
const CELL_WIDTH_PADDING = 5;
/** Excel の既定列幅（文字幅単位）。sheetFormatPr が無いブック用。 */
export const DEFAULT_COL_WIDTH_CHARS = 8.43;
/** Excel の既定行高（ポイント）。 */
export const DEFAULT_ROW_HEIGHT_POINTS = 15;
/** 96DPI における 1px 分の EMU。 */
const EMU_PER_PIXEL = 9525;

/** 列幅（文字幅単位）→ ピクセル。 */
export function colWidthCharsToPx(widthChars: number): number {
  if (!Number.isFinite(widthChars) || widthChars <= 0) return 0;
  return Math.round(widthChars * MAX_DIGIT_WIDTH + CELL_WIDTH_PADDING);
}

/** 行高（ポイント）→ ピクセル。 */
export function pointsToPx(points: number): number {
  if (!Number.isFinite(points) || points <= 0) return 0;
  return Math.round((points * 4) / 3);
}

/** EMU → ピクセル（小数を保つ。最終的な rect で丸める）。 */
export function emuToPx(emu: number | null | undefined): number {
  if (typeof emu !== "number" || !Number.isFinite(emu)) return 0;
  return emu / EMU_PER_PIXEL;
}

/**
 * 指定列（0 始まり）の幅をピクセルで返す。
 * `cols/col` の min..max（1 始まり・両端含む）に当たればその幅、無ければ既定幅。
 */
export function colWidthPx(geometry: SheetGeometry | undefined, col0: number): number {
  const col1 = col0 + 1;
  const span = geometry?.colWidths?.find((c) => col1 >= c.min && col1 <= c.max);
  const chars = span?.width ?? geometry?.defaultColWidth ?? DEFAULT_COL_WIDTH_CHARS;
  return colWidthCharsToPx(chars);
}

/** 指定行（0 始まり）の高さをピクセルで返す。`row@ht` があればそれ、無ければ既定高。 */
export function rowHeightPx(geometry: SheetGeometry | undefined, row0: number): number {
  const row1 = row0 + 1;
  const spec = geometry?.rowHeights?.find((r) => r.row === row1);
  const points = spec?.height ?? geometry?.defaultRowHeight ?? DEFAULT_ROW_HEIGHT_POINTS;
  return pointsToPx(points);
}

/**
 * 列 0..col0-1 の幅の合計（＝列 col0 の左端 x 座標）。
 * 行も同様に `rowTopPx`。列数が多いと O(n) だが、図形は数個なので問題にならない。
 */
export function colLeftPx(geometry: SheetGeometry | undefined, col0: number): number {
  let x = 0;
  for (let c = 0; c < col0; c++) x += colWidthPx(geometry, c);
  return x;
}

/** 行 0..row0-1 の高さの合計（＝行 row0 の上端 y 座標）。 */
export function rowTopPx(geometry: SheetGeometry | undefined, row0: number): number {
  let y = 0;
  for (let r = 0; r < row0; r++) y += rowHeightPx(geometry, r);
  return y;
}

/** ピクセル矩形。 */
export interface PixelRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * アンカー1件を Excel 座標系のピクセル矩形にする。
 *
 * - twoCellAnchor（to セルあり）: from セル + オフセット 〜 to セル + オフセット。
 * - oneCellAnchor（to セル無し）: from セル + オフセットを左上に、大きさは `ext`（EMU）。
 * - どちらも無い場合は 1 セル分にフォールバックする（大きさ 0 で消えないように）。
 */
export function drawingRectPx(
  geometry: SheetGeometryLike,
  anchor: DrawingAnchor,
): PixelRect {
  const left = colLeftPx(geometry, anchor.fromCol) + emuToPx(anchor.fromColOff);
  const top = rowTopPx(geometry, anchor.fromRow) + emuToPx(anchor.fromRowOff);

  // to セルがあるなら右下を実座標で出す（列/行をまたぐ図形の実寸になる）。
  if (anchor.toCol != null && anchor.toRow != null) {
    const right = colLeftPx(geometry, anchor.toCol) + emuToPx(anchor.toColOff);
    const bottom = rowTopPx(geometry, anchor.toRow) + emuToPx(anchor.toRowOff);
    return {
      left: Math.round(left),
      top: Math.round(top),
      // 逆順アンカー（to < from）でも負の幅にならないようにする。
      width: Math.max(1, Math.round(right - left)),
      height: Math.max(1, Math.round(bottom - top)),
    };
  }

  // oneCellAnchor: ext が実寸。
  const extW = emuToPx(anchor.extCx);
  const extH = emuToPx(anchor.extCy);
  return {
    left: Math.round(left),
    top: Math.round(top),
    width: Math.max(1, Math.round(extW > 0 ? extW : colWidthPx(geometry, anchor.fromCol))),
    height: Math.max(1, Math.round(extH > 0 ? extH : rowHeightPx(geometry, anchor.fromRow))),
  };
}

/** `drawingRectPx` は geometry 未指定（古いモデル/CSV 由来）でも既定値で動く。 */
type SheetGeometryLike = SheetGeometry | undefined;
