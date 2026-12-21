import { describe, expect, it } from "vitest";

import { computeHtmlDiffGutters } from "./htmlDiffGutter";

describe("computeHtmlDiffGutters", () => {
  it("returns no bars for empty old and new", () => {
    expect(computeHtmlDiffGutters("", "")).toEqual({ oldBars: [], newBars: [] });
  });

  it("returns no bars when texts are identical", () => {
    const text = "<html>\n<body>hi</body>\n</html>";
    expect(computeHtmlDiffGutters(text, text)).toEqual({ oldBars: [], newBars: [] });
  });

  it("marks the whole new side as added when old is empty (new file)", () => {
    const { oldBars, newBars } = computeHtmlDiffGutters("", "<p>a</p>\n<p>b</p>");
    expect(oldBars).toEqual([]);
    expect(newBars).toEqual([{ startFrac: 0, endFrac: 1, kind: "added" }]);
  });

  it("marks the whole old side as removed when new is empty (deleted file)", () => {
    const { oldBars, newBars } = computeHtmlDiffGutters("<p>a</p>\n<p>b</p>", "");
    expect(newBars).toEqual([]);
    expect(oldBars).toEqual([{ startFrac: 0, endFrac: 1, kind: "removed" }]);
  });

  it("detects a modified line range between unchanged anchors on both sides", () => {
    const oldText = "line1\nold-middle\nline3";
    const newText = "line1\nnew-middle\nline3";
    const { oldBars, newBars } = computeHtmlDiffGutters(oldText, newText);
    expect(oldBars).toEqual([{ startFrac: 1 / 3, endFrac: 2 / 3, kind: "modified" }]);
    expect(newBars).toEqual([{ startFrac: 1 / 3, endFrac: 2 / 3, kind: "modified" }]);
  });

  it("detects an inserted line as added-only (no old bar)", () => {
    const oldText = "a\nc";
    const newText = "a\nb\nc";
    const { oldBars, newBars } = computeHtmlDiffGutters(oldText, newText);
    expect(oldBars).toEqual([]);
    expect(newBars).toEqual([{ startFrac: 1 / 3, endFrac: 2 / 3, kind: "added" }]);
  });

  it("detects a removed line as removed-only (no new bar)", () => {
    const oldText = "a\nb\nc";
    const newText = "a\nc";
    const { oldBars, newBars } = computeHtmlDiffGutters(oldText, newText);
    expect(newBars).toEqual([]);
    expect(oldBars).toEqual([{ startFrac: 1 / 3, endFrac: 2 / 3, kind: "removed" }]);
  });
});
