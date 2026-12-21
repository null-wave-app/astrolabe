import { describe, expect, it } from "vitest";

import {
  compareRgbaStrip,
  getImageDiffBounds,
  MAX_IMAGE_DIMENSION,
  MAX_IMAGE_PIXELS,
} from "./imageDiff";

function pixels(...values: number[]) {
  return new Uint8ClampedArray(values);
}

describe("getImageDiffBounds", () => {
  it("permits a 4096 × 4096 texture but rejects oversized dimensions and pixel products", () => {
    expect(getImageDiffBounds({ width: 4096, height: 4096 }, { width: 1, height: 1 })).toEqual({
      width: 4096,
      height: 4096,
      pixelCount: MAX_IMAGE_PIXELS,
    });
    expect(() => getImageDiffBounds({ width: MAX_IMAGE_DIMENSION + 1, height: 1 }, { width: 1, height: 1 }))
      .toThrow(/一辺/);
    expect(() => getImageDiffBounds({ width: MAX_IMAGE_DIMENSION, height: 2049 }, { width: 2, height: 2 }))
      .toThrow(/画素/);
  });

  it.each([
    [{ width: 0, height: 1 }, { width: 1, height: 1 }],
    [{ width: -1, height: 1 }, { width: 1, height: 1 }],
    [{ width: Number.NaN, height: 1 }, { width: 1, height: 1 }],
    [{ width: Number.MAX_SAFE_INTEGER, height: Number.MAX_SAFE_INTEGER }, { width: 1, height: 1 }],
  ])("rejects malformed or overflowing image dimensions %#", (before, after) => {
    expect(() => getImageDiffBounds(before, after)).toThrow(/寸法|幅と高さ|一辺|画素/);
  });
});

describe("compareRgbaStrip", () => {
  it("keeps identical RGBA pixels black and counts a one-level channel change as red", () => {
    const result = compareRgbaStrip({
      before: pixels(0, 0, 0, 255, 100, 100, 100, 255),
      after: pixels(0, 0, 0, 255, 101, 100, 100, 255),
      width: 2,
      top: 0,
      height: 1,
      beforeDimensions: { width: 2, height: 1 },
      afterDimensions: { width: 2, height: 1 },
    });
    expect(result.changedPixels).toBe(1);
    expect(Array.from(result.rgba)).toEqual([0, 0, 0, 255, 255, 0, 0, 255]);
  });

  it("includes alpha in exact equality", () => {
    const result = compareRgbaStrip({
      before: pixels(50, 60, 70, 0),
      after: pixels(50, 60, 70, 1),
      width: 1,
      top: 0,
      height: 1,
      beforeDimensions: { width: 1, height: 1 },
      afterDimensions: { width: 1, height: 1 },
    });
    expect(result.changedPixels).toBe(1);
    expect(Array.from(result.rgba)).toEqual([255, 0, 0, 255]);
  });

  it("marks only one-sided padding red and leaves coordinates absent on both sides black", () => {
    const result = compareRgbaStrip({
      // 2×2 input strips for a 2×2 union area; the bottom-right coordinate is absent on both sides.
      before: pixels(1, 2, 3, 4, 0, 0, 0, 0, 5, 6, 7, 8, 0, 0, 0, 0),
      after: pixels(1, 2, 3, 4, 9, 9, 9, 9, 0, 0, 0, 0, 0, 0, 0, 0),
      width: 2,
      top: 0,
      height: 2,
      beforeDimensions: { width: 1, height: 2 },
      afterDimensions: { width: 2, height: 1 },
    });
    expect(result.changedPixels).toBe(2);
    expect(Array.from(result.rgba)).toEqual([
      0, 0, 0, 255, 255, 0, 0, 255,
      255, 0, 0, 255, 0, 0, 0, 255,
    ]);
  });

  it("rejects malformed strip byte lengths and out-of-range slices", () => {
    const common = {
      after: pixels(0, 0, 0, 255),
      width: 1,
      top: 0,
      height: 1,
      beforeDimensions: { width: 1, height: 1 },
      afterDimensions: { width: 1, height: 1 },
    };
    expect(() => compareRgbaStrip({ ...common, before: pixels(0, 0, 0) })).toThrow(/サイズ/);
    expect(() => compareRgbaStrip({ ...common, before: pixels(0, 0, 0, 255), top: 1 })).toThrow(/範囲/);
  });
});
