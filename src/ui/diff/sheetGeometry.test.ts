import { describe, expect, it } from "vitest";

import type { DrawingAnchor, SheetGeometry } from "../../domain/diff";
import {
  colLeftPx,
  colWidthCharsToPx,
  colWidthPx,
  drawingRectPx,
  emuToPx,
  pointsToPx,
  rowHeightPx,
  rowTopPx,
} from "./sheetGeometry";

/** 1px 分の EMU。テスト内で読みやすくするための補助。 */
const PX = 9525;

const anchor = (over: Partial<DrawingAnchor>): DrawingAnchor => ({
  sheetIndex: 0,
  kind: "image",
  fromRow: 0,
  fromCol: 0,
  ...over,
});

describe("単位変換", () => {
  it("既定列幅 8.43 文字は 64px（Excel の実測値と一致することの検算）", () => {
    expect(colWidthCharsToPx(8.43)).toBe(64);
  });

  it("既定行高 15pt は 20px", () => {
    expect(pointsToPx(15)).toBe(20);
  });

  it("EMU は 9525 で 1px", () => {
    expect(emuToPx(9525)).toBe(1);
    expect(emuToPx(952500)).toBe(100);
    expect(emuToPx(0)).toBe(0);
  });

  it("負値/非数は 0 に倒す（壊れたブックで NaN を伝播させない）", () => {
    expect(colWidthCharsToPx(-1)).toBe(0);
    expect(colWidthCharsToPx(Number.NaN)).toBe(0);
    expect(pointsToPx(-5)).toBe(0);
    expect(emuToPx(undefined)).toBe(0);
    expect(emuToPx(null)).toBe(0);
    expect(emuToPx(Number.NaN)).toBe(0);
  });
});

describe("列幅 / 行高の解決", () => {
  const geometry: SheetGeometry = {
    defaultColWidth: 10,
    defaultRowHeight: 18,
    // 列 1..2（1 始まり）＝ 0 始まりで 0..1 に 20 文字。
    colWidths: [{ min: 1, max: 2, width: 20 }],
    // 行 3（1 始まり）＝ 0 始まりで 2 に 30pt。
    rowHeights: [{ row: 3, height: 30 }],
  };

  it("cols の範囲内は指定幅、範囲外は既定幅", () => {
    expect(colWidthPx(geometry, 0)).toBe(colWidthCharsToPx(20));
    expect(colWidthPx(geometry, 1)).toBe(colWidthCharsToPx(20));
    expect(colWidthPx(geometry, 2)).toBe(colWidthCharsToPx(10));
  });

  it("ht 指定行はその高さ、それ以外は既定高", () => {
    expect(rowHeightPx(geometry, 2)).toBe(pointsToPx(30));
    expect(rowHeightPx(geometry, 0)).toBe(pointsToPx(18));
  });

  it("geometry が無ければ Excel の既定値（64px / 20px）を使う", () => {
    expect(colWidthPx(undefined, 0)).toBe(64);
    expect(rowHeightPx(undefined, 0)).toBe(20);
  });

  it("累積座標は手前の列/行の合計になる", () => {
    // 列 0,1 が 20 文字、列 2 が 10 文字。
    expect(colLeftPx(geometry, 0)).toBe(0);
    expect(colLeftPx(geometry, 1)).toBe(colWidthCharsToPx(20));
    expect(colLeftPx(geometry, 3)).toBe(colWidthCharsToPx(20) * 2 + colWidthCharsToPx(10));
    // 行 0,1 が 18pt、行 2 が 30pt。
    expect(rowTopPx(geometry, 0)).toBe(0);
    expect(rowTopPx(geometry, 3)).toBe(pointsToPx(18) * 2 + pointsToPx(30));
  });
});

describe("drawingRectPx", () => {
  // 全列 64px / 全行 20px の素直なシート（既定値のみ）。
  const plain: SheetGeometry = { colWidths: [], rowHeights: [] };

  it("twoCellAnchor はセル範囲＋オフセットで矩形になる", () => {
    // B3(=col1,row2) から E7(=col4,row6)。オフセットは左上 1px / 右下 3px。
    const rect = drawingRectPx(
      plain,
      anchor({
        fromCol: 1,
        fromRow: 2,
        toCol: 4,
        toRow: 6,
        fromColOff: PX,
        fromRowOff: PX,
        toColOff: 3 * PX,
        toRowOff: 3 * PX,
      }),
    );
    expect(rect.left).toBe(64 * 1 + 1);
    expect(rect.top).toBe(20 * 2 + 1);
    // 右端 = 64*4 + 3、左端 = 64+1 → 幅 = 256+3-65
    expect(rect.width).toBe(64 * 4 + 3 - (64 + 1));
    expect(rect.height).toBe(20 * 6 + 3 - (20 * 2 + 1));
  });

  it("オフセットが無くてもセル境界どおりの矩形になる", () => {
    const rect = drawingRectPx(plain, anchor({ fromCol: 0, fromRow: 0, toCol: 2, toRow: 1 }));
    expect(rect).toEqual({ left: 0, top: 0, width: 128, height: 20 });
  });

  it("oneCellAnchor は ext（EMU）が実寸になる", () => {
    const rect = drawingRectPx(
      plain,
      anchor({ fromCol: 1, fromRow: 1, extCx: 952500, extCy: 476250 }),
    );
    expect(rect.left).toBe(64);
    expect(rect.top).toBe(20);
    expect(rect.width).toBe(100);
    expect(rect.height).toBe(50);
  });

  it("to も ext も無ければ 1 セル分にフォールバックする（消えないように）", () => {
    const rect = drawingRectPx(plain, anchor({ fromCol: 0, fromRow: 0 }));
    expect(rect.width).toBe(64);
    expect(rect.height).toBe(20);
  });

  it("逆順アンカー（to < from）でも負のサイズにしない", () => {
    const rect = drawingRectPx(plain, anchor({ fromCol: 5, fromRow: 5, toCol: 1, toRow: 1 }));
    expect(rect.width).toBeGreaterThan(0);
    expect(rect.height).toBeGreaterThan(0);
  });

  it("行高・列幅が可変なシートでも実寸を反映する", () => {
    const geometry: SheetGeometry = {
      colWidths: [{ min: 1, max: 1, width: 30 }],
      rowHeights: [{ row: 1, height: 60 }],
    };
    // A1 は幅 30 文字・高さ 60pt。A1 だけを覆う twoCellAnchor。
    const rect = drawingRectPx(geometry, anchor({ fromCol: 0, fromRow: 0, toCol: 1, toRow: 1 }));
    expect(rect.width).toBe(colWidthCharsToPx(30));
    expect(rect.height).toBe(pointsToPx(60));
  });
});
