import { describe, expect, it } from "vitest";

import type { DiffHunk } from "../../domain/diff";
import { hunkFirstChangedNewLine } from "./hunkGlyphs";

function hunk(overrides: Partial<DiffHunk> = {}): DiffHunk {
  return {
    oldStart: 1,
    oldLines: 0,
    newStart: 1,
    newLines: 0,
    lines: [],
    ...overrides,
  };
}

describe("hunkFirstChangedNewLine", () => {
  it("returns the new-side line of the first add after leading context", () => {
    const h = hunk({
      newStart: 10,
      lines: [
        { kind: "context", content: "a" },
        { kind: "context", content: "b" },
        { kind: "add", content: "c" },
      ],
    });
    // 10 (context) -> 11 (context) -> 12 (add)
    expect(hunkFirstChangedNewLine(h)).toBe(12);
  });

  it("returns newStart when a deletion is the first line", () => {
    const h = hunk({
      newStart: 42,
      lines: [
        { kind: "del", content: "gone" },
        { kind: "context", content: "kept" },
      ],
    });
    expect(hunkFirstChangedNewLine(h)).toBe(42);
  });

  it("returns newStart when the first line is already a change", () => {
    const h = hunk({
      newStart: 5,
      lines: [{ kind: "add", content: "x" }],
    });
    expect(hunkFirstChangedNewLine(h)).toBe(5);
  });

  it("falls back to newStart for a pure-context hunk", () => {
    const h = hunk({
      newStart: 7,
      lines: [
        { kind: "context", content: "a" },
        { kind: "context", content: "b" },
      ],
    });
    expect(hunkFirstChangedNewLine(h)).toBe(7);
  });
});
