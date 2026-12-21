import { describe, expect, it } from "vitest";

import { parseConflictLines } from "./conflictHighlight";

describe("parseConflictLines", () => {
  it("returns [] when there are no conflict markers", () => {
    expect(parseConflictLines("hello\nworld")).toEqual([]);
    expect(parseConflictLines("")).toEqual([]);
  });

  it("classifies ours / marker / theirs lines of a standard conflict", () => {
    const text = ["a", "<<<<<<< HEAD", "ours1", "ours2", "=======", "theirs1", ">>>>>>> branch", "b"].join(
      "\n",
    );
    const got = parseConflictLines(text);
    expect(got).toEqual([
      { line: 2, kind: "marker" }, // <<<<<<<
      { line: 3, kind: "ours" },
      { line: 4, kind: "ours" },
      { line: 5, kind: "marker" }, // =======
      { line: 6, kind: "theirs" },
      { line: 7, kind: "marker" }, // >>>>>>>
    ]);
    // 競合外の行(1,8)は含めない。
    expect(got.some((e) => e.line === 1 || e.line === 8)).toBe(false);
  });

  it("treats the diff3 base separator ||||||| as a marker (base stays ours-colored)", () => {
    const text = [
      "<<<<<<< ours",
      "o",
      "||||||| base",
      "base-line",
      "=======",
      "t",
      ">>>>>>> theirs",
    ].join("\n");
    const got = parseConflictLines(text);
    expect(got.find((e) => e.line === 3)?.kind).toBe("marker"); // |||||||
    expect(got.find((e) => e.line === 4)?.kind).toBe("ours"); // base-line stays ours
    expect(got.find((e) => e.line === 6)?.kind).toBe("theirs");
  });

  it("handles multiple conflict blocks", () => {
    const text = [
      "<<<<<<< a",
      "o1",
      "=======",
      "t1",
      ">>>>>>> a",
      "mid",
      "<<<<<<< b",
      "o2",
      "=======",
      "t2",
      ">>>>>>> b",
    ].join("\n");
    const got = parseConflictLines(text);
    expect(got.filter((e) => e.kind === "ours").map((e) => e.line)).toEqual([2, 8]);
    expect(got.filter((e) => e.kind === "theirs").map((e) => e.line)).toEqual([4, 10]);
    // "mid"(line 6) は競合外なので含まれない。
    expect(got.some((e) => e.line === 6)).toBe(false);
  });
});
