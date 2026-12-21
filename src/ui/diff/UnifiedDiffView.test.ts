import { describe, expect, it } from "vitest";

import type { DiffHunk } from "../../domain/diff";
import { hunkToRows } from "./UnifiedDiffView";

describe("hunkToRows", () => {
  it("assigns old/new line numbers per kind", () => {
    const hunk: DiffHunk = {
      oldStart: 10,
      oldLines: 3,
      newStart: 20,
      newLines: 3,
      lines: [
        { kind: "context", content: "a" },
        { kind: "del", content: "b" },
        { kind: "add", content: "c" },
        { kind: "context", content: "d" },
      ],
    };
    expect(hunkToRows(hunk)).toEqual([
      { kind: "context", oldNo: 10, newNo: 20, content: "a" },
      { kind: "del", oldNo: 11, newNo: null, content: "b" },
      { kind: "add", oldNo: null, newNo: 21, content: "c" },
      { kind: "context", oldNo: 12, newNo: 22, content: "d" },
    ]);
  });

  it("advances only the new counter across consecutive adds", () => {
    const hunk: DiffHunk = {
      oldStart: 1,
      oldLines: 1,
      newStart: 1,
      newLines: 3,
      lines: [
        { kind: "context", content: "x" },
        { kind: "add", content: "y" },
        { kind: "add", content: "z" },
      ],
    };
    const rows = hunkToRows(hunk);
    expect(rows.map((r) => r.newNo)).toEqual([1, 2, 3]);
    expect(rows.map((r) => r.oldNo)).toEqual([1, null, null]);
  });

  it("returns an empty array for an empty hunk", () => {
    const hunk: DiffHunk = { oldStart: 1, oldLines: 0, newStart: 1, newLines: 0, lines: [] };
    expect(hunkToRows(hunk)).toEqual([]);
  });
});
