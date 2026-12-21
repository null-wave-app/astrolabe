import { describe, expect, it } from "vitest";

import { filterPaths, fuzzyScore } from "./fuzzyPath";

describe("fuzzyScore — subsequence match with compactness ranking", () => {
  it("returns 0 for an empty query (everything matches)", () => {
    expect(fuzzyScore("", "src/foo.ts")).toBe(0);
  });

  it("returns null when the query is not a subsequence", () => {
    expect(fuzzyScore("xyz", "src/foo.ts")).toBeNull();
    // order matters: characters must appear in sequence
    expect(fuzzyScore("of", "src/foo.ts")).toBeNull();
  });

  it("matches a contiguous substring (case-insensitive)", () => {
    expect(fuzzyScore("FOO", "src/foo.ts")).not.toBeNull();
  });

  it("ranks a compact/contiguous match better (lower) than a scattered one", () => {
    const compact = fuzzyScore("foo", "src/foo.ts")!;
    const scattered = fuzzyScore("foo", "f_o_o_bar.ts")!;
    expect(compact).toBeLessThan(scattered);
  });
});

describe("filterPaths", () => {
  const paths = [
    "src/foo.ts",
    "src/foobar.ts",
    "src/ui/graph/CommitGraphPanel.tsx",
    "README.md",
    "src/lib/commitSearch.ts",
  ];

  it("returns the head slice (capped) for an empty query", () => {
    expect(filterPaths("", paths, 3)).toEqual(paths.slice(0, 3));
  });

  it("keeps only subsequence matches", () => {
    const result = filterPaths("commit", paths);
    expect(result).toContain("src/lib/commitSearch.ts");
    expect(result).toContain("src/ui/graph/CommitGraphPanel.tsx");
    expect(result).not.toContain("README.md");
  });

  it("caps the number of results", () => {
    const many = Array.from({ length: 200 }, (_, i) => `src/file${i}.ts`);
    expect(filterPaths("file", many, 50)).toHaveLength(50);
  });

  it("ranks the tighter match first", () => {
    const result = filterPaths("foo", paths);
    expect(result[0]).toBe("src/foo.ts");
  });
});
