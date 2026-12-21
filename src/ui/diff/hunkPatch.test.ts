import { describe, expect, it } from "vitest";

import type { DiffHunk, FileDiff } from "../../domain/diff";
import { buildHunkPatch, buildLinePatch, buildLinesPatch } from "./hunkPatch";

function makeFileDiff(overrides: Partial<FileDiff> = {}): FileDiff {
  return {
    newPath: "src/foo.ts",
    status: "modified",
    isBinary: false,
    omitted: false,
    hunks: [],
    ...overrides,
  };
}

describe("buildHunkPatch", () => {
  it("builds a minimal single-hunk patch with context/add/del lines", () => {
    const fileDiff = makeFileDiff();
    const hunk: DiffHunk = {
      oldStart: 10,
      oldLines: 4,
      newStart: 10,
      newLines: 5,
      lines: [
        { kind: "context", content: "function foo() {" },
        { kind: "del", content: "  return 1;" },
        { kind: "add", content: "  return 2;" },
        { kind: "add", content: "  // comment" },
        { kind: "context", content: "}" },
      ],
    };

    const patch = buildHunkPatch(fileDiff, hunk);

    expect(patch).toBe(
      [
        "diff --git a/src/foo.ts b/src/foo.ts",
        "--- a/src/foo.ts",
        "+++ b/src/foo.ts",
        "@@ -10,4 +10,5 @@",
        " function foo() {",
        "-  return 1;",
        "+  return 2;",
        "+  // comment",
        " }",
        "",
      ].join("\n"),
    );
  });

  it("uses oldPath for the a/ side when the file was renamed", () => {
    const fileDiff = makeFileDiff({
      oldPath: "src/old-name.ts",
      newPath: "src/new-name.ts",
      status: "renamed",
    });
    const hunk: DiffHunk = {
      oldStart: 1,
      oldLines: 1,
      newStart: 1,
      newLines: 1,
      lines: [{ kind: "context", content: "export {};" }],
    };

    const patch = buildHunkPatch(fileDiff, hunk);

    expect(patch.split("\n").slice(0, 3)).toEqual([
      "diff --git a/src/old-name.ts b/src/new-name.ts",
      "--- a/src/old-name.ts",
      "+++ b/src/new-name.ts",
    ]);
  });

  it("handles a pure-addition hunk (no context/del lines) at file start", () => {
    const fileDiff = makeFileDiff();
    const hunk: DiffHunk = {
      oldStart: 0,
      oldLines: 0,
      newStart: 1,
      newLines: 2,
      lines: [
        { kind: "add", content: "line one" },
        { kind: "add", content: "line two" },
      ],
    };

    const patch = buildHunkPatch(fileDiff, hunk);

    expect(patch).toBe(
      [
        "diff --git a/src/foo.ts b/src/foo.ts",
        "--- a/src/foo.ts",
        "+++ b/src/foo.ts",
        "@@ -0,0 +1,2 @@",
        "+line one",
        "+line two",
        "",
      ].join("\n"),
    );
  });

  it("every line (including the final one) ends with \\n", () => {
    const fileDiff = makeFileDiff();
    const hunk: DiffHunk = {
      oldStart: 1,
      oldLines: 1,
      newStart: 1,
      newLines: 1,
      lines: [{ kind: "context", content: "x" }],
    };

    const patch = buildHunkPatch(fileDiff, hunk);
    expect(patch.endsWith("\n")).toBe(true);
    expect(patch.split("\n").filter((l) => l.length > 0)).toHaveLength(5);
  });
});

describe("buildLinePatch", () => {
  // hunk.lines のインデックス:
  // 0: context "function foo() {"
  // 1: del     "  return 1;"
  // 2: del     "  return old();"
  // 3: add     "  return 2;"
  // 4: add     "  // comment"
  // 5: context "}"
  function makeMixedHunk(): DiffHunk {
    return {
      oldStart: 10,
      oldLines: 4,
      newStart: 10,
      newLines: 4,
      lines: [
        { kind: "context", content: "function foo() {" },
        { kind: "del", content: "  return 1;" },
        { kind: "del", content: "  return old();" },
        { kind: "add", content: "  return 2;" },
        { kind: "add", content: "  // comment" },
        { kind: "context", content: "}" },
      ],
    };
  }

  it("keeps selected +/- lines, converts unselected del to context, drops unselected add", () => {
    const fileDiff = makeFileDiff();
    const hunk = makeMixedHunk();
    // 選択: index 1 (del "return 1;") と index 3 (add "return 2;") のみ。
    // index 2 (del "return old();") は未選択 → context に変換。
    // index 4 (add "// comment") は未選択 → 丸ごと落とす。
    const patch = buildLinePatch(fileDiff, hunk, new Set([1, 3]));

    expect(patch).toBe(
      [
        "diff --git a/src/foo.ts b/src/foo.ts",
        "--- a/src/foo.ts",
        "+++ b/src/foo.ts",
        // old: context(2) + selected-del(1) + unselected-del-as-context(1) = 4
        // new: context(2) + unselected-del-as-context(1) + selected-add(1) = 4
        "@@ -10,4 +10,4 @@",
        " function foo() {",
        "-  return 1;",
        "   return old();",
        "+  return 2;",
        " }",
        "",
      ].join("\n"),
    );
  });

  it("selecting every changed line reproduces buildHunkPatch's output", () => {
    const fileDiff = makeFileDiff();
    const hunk = makeMixedHunk();
    const allChangedIndices = new Set(
      hunk.lines
        .map((line, index) => ({ line, index }))
        .filter(({ line }) => line.kind !== "context")
        .map(({ index }) => index),
    );

    const linePatch = buildLinePatch(fileDiff, hunk, allChangedIndices);
    const hunkPatch = buildHunkPatch(fileDiff, hunk);

    expect(linePatch).toBe(hunkPatch);
  });

  it("selecting no lines turns all del lines into context and drops all add lines", () => {
    const fileDiff = makeFileDiff();
    const hunk = makeMixedHunk();

    const patch = buildLinePatch(fileDiff, hunk, new Set());

    expect(patch).toBe(
      [
        "diff --git a/src/foo.ts b/src/foo.ts",
        "--- a/src/foo.ts",
        "+++ b/src/foo.ts",
        "@@ -10,4 +10,4 @@",
        " function foo() {",
        "   return 1;",
        "   return old();",
        " }",
        "",
      ].join("\n"),
    );
  });

  it("recomputes @@ counts correctly for a subset selection with multiple adds/dels", () => {
    const fileDiff = makeFileDiff();
    const hunk = makeMixedHunk();
    // 選択: 両方の del (index 1, 2) + 片方の add (index 3) のみ。
    const patch = buildLinePatch(fileDiff, hunk, new Set([1, 2, 3]));
    const lines = patch.split("\n");

    expect(lines[3]).toBe("@@ -10,4 +10,3 @@");
    expect(lines.slice(4, -1)).toEqual([
      " function foo() {",
      "-  return 1;",
      "-  return old();",
      "+  return 2;",
      " }",
    ]);
  });

  it("handles a pure-addition hunk, selecting only some of the added lines", () => {
    const fileDiff = makeFileDiff();
    const hunk: DiffHunk = {
      oldStart: 0,
      oldLines: 0,
      newStart: 1,
      newLines: 3,
      lines: [
        { kind: "add", content: "line one" },
        { kind: "add", content: "line two" },
        { kind: "add", content: "line three" },
      ],
    };

    const patch = buildLinePatch(fileDiff, hunk, new Set([0, 2]));

    expect(patch).toBe(
      [
        "diff --git a/src/foo.ts b/src/foo.ts",
        "--- a/src/foo.ts",
        "+++ b/src/foo.ts",
        "@@ -0,0 +1,2 @@",
        "+line one",
        "+line three",
        "",
      ].join("\n"),
    );
  });

  it("uses oldPath for the a/ side when the file was renamed", () => {
    const fileDiff = makeFileDiff({
      oldPath: "src/old-name.ts",
      newPath: "src/new-name.ts",
      status: "renamed",
    });
    const hunk: DiffHunk = {
      oldStart: 1,
      oldLines: 2,
      newStart: 1,
      newLines: 2,
      lines: [
        { kind: "del", content: "old line" },
        { kind: "add", content: "new line" },
        { kind: "context", content: "export {};" },
      ],
    };

    const patch = buildLinePatch(fileDiff, hunk, new Set([0, 1]));

    expect(patch.split("\n").slice(0, 3)).toEqual([
      "diff --git a/src/old-name.ts b/src/new-name.ts",
      "--- a/src/old-name.ts",
      "+++ b/src/new-name.ts",
    ]);
  });

  it("every line (including the final one) ends with \\n", () => {
    const fileDiff = makeFileDiff();
    const hunk = makeMixedHunk();
    const patch = buildLinePatch(fileDiff, hunk, new Set([1, 3]));
    expect(patch.endsWith("\n")).toBe(true);
  });
});

describe("buildLinesPatch", () => {
  function makeMixedHunk(overrides: Partial<DiffHunk> = {}): DiffHunk {
    return {
      oldStart: 10,
      oldLines: 4,
      newStart: 10,
      newLines: 4,
      lines: [
        { kind: "context", content: "function foo() {" },
        { kind: "del", content: "  return 1;" },
        { kind: "add", content: "  return 2;" },
        { kind: "context", content: "}" },
      ],
      ...overrides,
    };
  }

  it("returns null when no lines are selected in any hunk", () => {
    const fileDiff = makeFileDiff();
    const hunkA = makeMixedHunk();
    const hunkB = makeMixedHunk({ oldStart: 40, newStart: 40 });

    const patch = buildLinesPatch(fileDiff, [
      { hunk: hunkA, keys: new Set() },
      { hunk: hunkB, keys: new Set() },
    ]);

    expect(patch).toBeNull();
  });

  it("emits one file header followed by only the hunks that have selections", () => {
    const fileDiff = makeFileDiff();
    const hunkA = makeMixedHunk();
    const hunkB = makeMixedHunk({ oldStart: 40, newStart: 40 });

    // hunkA: select the del (index 1) + add (index 2). hunkB: nothing selected → skipped.
    const patch = buildLinesPatch(fileDiff, [
      { hunk: hunkA, keys: new Set([1, 2]) },
      { hunk: hunkB, keys: new Set() },
    ]);

    expect(patch).toBe(
      [
        "diff --git a/src/foo.ts b/src/foo.ts",
        "--- a/src/foo.ts",
        "+++ b/src/foo.ts",
        "@@ -10,3 +10,3 @@",
        " function foo() {",
        "-  return 1;",
        "+  return 2;",
        " }",
        "",
      ].join("\n"),
    );
  });

  it("combines multiple hunks under a single file header in order", () => {
    const fileDiff = makeFileDiff();
    const hunkA = makeMixedHunk();
    const hunkB = makeMixedHunk({ oldStart: 40, newStart: 40 });

    const patch = buildLinesPatch(fileDiff, [
      { hunk: hunkA, keys: new Set([1, 2]) },
      { hunk: hunkB, keys: new Set([1, 2]) },
    ]);

    // A single file header, then two @@ sections.
    expect(patch).toBe(
      [
        "diff --git a/src/foo.ts b/src/foo.ts",
        "--- a/src/foo.ts",
        "+++ b/src/foo.ts",
        "@@ -10,3 +10,3 @@",
        " function foo() {",
        "-  return 1;",
        "+  return 2;",
        " }",
        "@@ -40,3 +40,3 @@",
        " function foo() {",
        "-  return 1;",
        "+  return 2;",
        " }",
        "",
      ].join("\n"),
    );
    expect((patch?.match(/^diff --git/gm) ?? []).length).toBe(1);
  });
});
