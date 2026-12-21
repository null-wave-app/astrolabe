import { describe, expect, it } from "vitest";

import { isVisibleBox, overlayBoxStyle, toDocumentRect } from "./overlayBox";

describe("toDocumentRect", () => {
  it("adds scroll offsets to viewport-relative top/left, keeps size", () => {
    const doc = toDocumentRect({ top: 100, left: 8, width: 500, height: 270 }, 900, 0);
    expect(doc).toEqual({ top: 1000, left: 8, width: 500, height: 270 });
  });

  it("handles both axes and zero scroll", () => {
    expect(toDocumentRect({ top: 10, left: 20, width: 5, height: 6 }, 0, 0)).toEqual({
      top: 10,
      left: 20,
      width: 5,
      height: 6,
    });
    expect(toDocumentRect({ top: -50, left: -30, width: 5, height: 6 }, 200, 40)).toEqual({
      top: 150,
      left: 10,
      width: 5,
      height: 6,
    });
  });
});

describe("isVisibleBox", () => {
  it("keeps positive-size boxes (even far below the fold — document coords scroll into view)", () => {
    expect(isVisibleBox({ top: 99999, left: 0, width: 500, height: 270 })).toBe(true);
    expect(isVisibleBox({ top: -5000, left: 0, width: 10, height: 10 })).toBe(true);
  });

  it("rejects zero or negative sizes only", () => {
    expect(isVisibleBox({ top: 0, left: 0, width: 0, height: 40 })).toBe(false);
    expect(isVisibleBox({ top: 0, left: 0, width: 40, height: 0 })).toBe(false);
    expect(isVisibleBox({ top: 0, left: 0, width: -1, height: 40 })).toBe(false);
  });
});

describe("overlayBoxStyle", () => {
  const rect = { top: 1000, left: 8, width: 500, height: 270 };

  it("is absolutely positioned, non-interactive, and uses document coords", () => {
    const s = overlayBoxStyle("add", rect);
    expect(s).toContain("position:absolute");
    expect(s).toContain("pointer-events:none");
    expect(s).toContain("top:1000px");
    expect(s).toContain("left:8px");
    expect(s).toContain("width:500px");
    expect(s).toContain("height:270px");
  });

  it("uses green solid border for add, red dashed for remove", () => {
    expect(overlayBoxStyle("add", rect)).toContain("border:2px solid #22c55e");
    expect(overlayBoxStyle("add", rect)).toContain("rgba(34,197,94,0.15)");
    expect(overlayBoxStyle("remove", rect)).toContain("border:2px dashed #ef4444");
    expect(overlayBoxStyle("remove", rect)).toContain("rgba(239,68,68,0.15)");
  });

  it("clamps sub-2px sizes to a minimum so hairline changes stay visible", () => {
    const s = overlayBoxStyle("add", { top: 5, left: 5, width: 0, height: 1 });
    expect(s).toContain("width:2px");
    expect(s).toContain("height:2px");
  });
});
