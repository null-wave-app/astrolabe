import { describe, expect, it } from "vitest";

import type { FileChange } from "../../domain/types";
import { filterFiles } from "../detail/StagingView";
import {
  baseNameOf,
  filterPathItems,
  filterQuickOpen,
  fuzzyScore,
  isExcludedPath,
  isIncludedPath,
  joinRelPath,
} from "./browsePaths";

describe("joinRelPath", () => {
  it("returns the child name at repo root (empty dir)", () => {
    expect(joinRelPath("", "src")).toBe("src");
  });

  it("joins with a single slash", () => {
    expect(joinRelPath("src", "App.tsx")).toBe("src/App.tsx");
    expect(joinRelPath("src/ui", "browse")).toBe("src/ui/browse");
  });

  it("collapses a trailing slash on the dir", () => {
    expect(joinRelPath("src/", "App.tsx")).toBe("src/App.tsx");
  });
});

describe("baseNameOf", () => {
  it("takes the last segment for both slash styles", () => {
    expect(baseNameOf("src/ui/App.tsx")).toBe("App.tsx");
    expect(baseNameOf("src\\ui\\App.tsx")).toBe("App.tsx");
    expect(baseNameOf("README.md")).toBe("README.md");
  });

  it("ignores trailing separators", () => {
    expect(baseNameOf("src/ui/")).toBe("ui");
  });
});

describe("fuzzyScore", () => {
  it("matches an empty query with zero score", () => {
    expect(fuzzyScore("", "anything")).toEqual({ score: 0, positions: [] });
  });

  it("returns null when the query is not a subsequence", () => {
    expect(fuzzyScore("xyz", "src/app.ts")).toBeNull();
  });

  it("matches a subsequence and records positions", () => {
    const res = fuzzyScore("app", "src/app.ts");
    expect(res).not.toBeNull();
    expect(res?.positions).toEqual([4, 5, 6]);
  });

  it("scores contiguous, boundary-aligned matches higher than scattered ones", () => {
    const contiguous = fuzzyScore("app", "src/app.ts");
    const scattered = fuzzyScore("app", "a_p_p_x");
    expect(contiguous).not.toBeNull();
    expect(scattered).not.toBeNull();
    expect((contiguous as { score: number }).score).toBeGreaterThan(
      (scattered as { score: number }).score,
    );
  });
});

describe("filterQuickOpen", () => {
  const files = [
    "src/App.tsx",
    "src/ui/browse/BrowseView.tsx",
    "src/store/app.ts",
    "README.md",
    "package.json",
  ];

  it("returns all (up to limit) for an empty query, preserving order", () => {
    const res = filterQuickOpen(files, { query: "" });
    expect(res.matches.map((m) => m.path)).toEqual(files);
    expect(res.invalidQueryRegex).toBe(false);
    expect(res.invalidIncludeRegex).toBe(false);
    expect(res.invalidExcludeRegex).toBe(false);
  });

  it("filters to subsequence matches only", () => {
    const res = filterQuickOpen(files, { query: "browse" });
    expect(res.matches.map((m) => m.path)).toEqual(["src/ui/browse/BrowseView.tsx"]);
  });

  it("is case-insensitive and ignores whitespace in the query", () => {
    const res = filterQuickOpen(files, { query: "  APP  " });
    expect(res.matches.length).toBeGreaterThan(0);
    expect(res.matches.some((m) => m.path === "src/App.tsx")).toBe(true);
  });

  it("treats space-separated filename terms as fuzzy AND conditions", () => {
    const res = filterQuickOpen(files, { query: "store app" });
    expect(res.matches.map((m) => m.path)).toEqual(["src/store/app.ts"]);
  });

  it("ranks a basename match above an incidental path match", () => {
    const res = filterQuickOpen(files, { query: "app" });
    // "src/App.tsx" と "src/store/app.ts" は両方 basename に "app" を含む。
    // "src/ui/browse/BrowseView.tsx" は subsequence でヒットしうるが下位に来る。
    expect(
      res.matches[0].path === "src/App.tsx" || res.matches[0].path === "src/store/app.ts",
    ).toBe(true);
  });

  it("always ranks an exact or partial filename match above a path-only fuzzy match", () => {
    const filesFromScreenshot = [
      "Assets/Scenes/SceneNamesArchive/Bootstrap.cs",
      "Assets/Scenes/SceneNameRegistry.cs",
      "Assets/Scripts/SceneNames.cs",
      "Assets/Scripts/SceneNameHelpers.cs",
    ];

    expect(filterQuickOpen(filesFromScreenshot, { query: "SceneNames.cs" }).matches[0].path).toBe(
      "Assets/Scripts/SceneNames.cs",
    );
    expect(filterQuickOpen(filesFromScreenshot, { query: "SceneNames" }).matches[0].path).toBe(
      "Assets/Scripts/SceneNames.cs",
    );
  });

  it("respects the limit", () => {
    const many = Array.from({ length: 50 }, (_, i) => `file${i}.ts`);
    expect(filterQuickOpen(many, { query: "" }, 10).matches).toHaveLength(10);
  });

  it("requires every whitespace/comma-separated include term", () => {
    const res = filterQuickOpen(files, { query: "", include: "src, .tsx" });
    expect(res.matches.map((m) => m.path)).toEqual([
      "src/App.tsx",
      "src/ui/browse/BrowseView.tsx",
    ]);
  });

  it("combines include AND and exclude OR filters", () => {
    const res = filterQuickOpen(files, {
      query: "",
      include: "src",
      exclude: "browse store",
    });
    expect(res.matches.map((m) => m.path)).toEqual(["src/App.tsx"]);
  });

  // ── 除外（部分文字列, 非 regex）──
  it("drops paths containing an exclude substring (empty query = all-but-excluded)", () => {
    const res = filterQuickOpen(files, { query: "", exclude: "src" });
    expect(res.matches.map((m) => m.path)).toEqual(["README.md", "package.json"]);
  });

  it("treats exclude as a whitespace/comma-separated substring list (case-insensitive)", () => {
    const res = filterQuickOpen(files, { query: "", exclude: "README, PACKAGE" });
    // README.md と package.json が除外され、src/* が残る。
    expect(res.matches.map((m) => m.path)).toEqual([
      "src/App.tsx",
      "src/ui/browse/BrowseView.tsx",
      "src/store/app.ts",
    ]);
  });

  it("applies exclude on top of a fuzzy query match", () => {
    const res = filterQuickOpen(files, { query: "app", exclude: "store" });
    // "app" は App.tsx / store/app.ts にヒットするが、store を除外。
    expect(res.matches.some((m) => m.path === "src/store/app.ts")).toBe(false);
    expect(res.matches.some((m) => m.path === "src/App.tsx")).toBe(true);
  });

  // ── regex モード ──
  it("matches paths by a case-insensitive regex when regex=true", () => {
    const res = filterQuickOpen(files, { query: "\\.tsx?$", regex: true });
    expect(res.matches.map((m) => m.path)).toEqual([
      "src/App.tsx",
      "src/ui/browse/BrowseView.tsx",
      "src/store/app.ts",
    ]);
    expect(res.invalidQueryRegex).toBe(false);
  });

  it("returns all for an empty regex query", () => {
    const res = filterQuickOpen(files, { query: "", regex: true });
    expect(res.matches.map((m) => m.path)).toEqual(files);
  });

  it("drops paths matching the exclude regex", () => {
    const res = filterQuickOpen(files, { query: "", exclude: "^src/", regex: true });
    expect(res.matches.map((m) => m.path)).toEqual(["README.md", "package.json"]);
    expect(res.invalidExcludeRegex).toBe(false);
  });

  it("keeps only paths matching the include regex", () => {
    const res = filterQuickOpen(files, { query: "", include: "^src/.+\\.tsx$", regex: true });
    expect(res.matches.map((m) => m.path)).toEqual([
      "src/App.tsx",
      "src/ui/browse/BrowseView.tsx",
    ]);
    expect(res.invalidIncludeRegex).toBe(false);
  });

  it("does not throw on an invalid query regex; signals it and returns none", () => {
    const res = filterQuickOpen(files, { query: "[", regex: true });
    expect(res.invalidQueryRegex).toBe(true);
    expect(res.matches).toEqual([]);
  });

  it("does not throw on an invalid exclude regex; signals it and ignores the exclude", () => {
    const res = filterQuickOpen(files, { query: "", exclude: "(", regex: true });
    expect(res.invalidExcludeRegex).toBe(true);
    // 除外は無視され全件残る。
    expect(res.matches.map((m) => m.path)).toEqual(files);
  });

  it("does not throw on an invalid include regex; signals it and ignores the include", () => {
    const res = filterQuickOpen(files, { query: "", include: "(", regex: true });
    expect(res.invalidIncludeRegex).toBe(true);
    expect(res.matches.map((m) => m.path)).toEqual(files);
  });
});

describe("filterPathItems", () => {
  it("uses case-insensitive contiguous substring terms joined by AND", () => {
    const items = [
      { newPath: "src/Steam/SceneNames.cs" },
      { newPath: "src/S/cat/Te/am/Names.cs" },
      { newPath: "docs/steam-notes.md" },
    ];

    expect(filterPathItems(items, "STEAM").map((item) => item.newPath)).toEqual([
      "src/Steam/SceneNames.cs",
      "docs/steam-notes.md",
    ]);
    expect(filterPathItems(items, "steam scene").map((item) => item.newPath)).toEqual([
      "src/Steam/SceneNames.cs",
    ]);
  });

  it("preserves the original order when the filter is empty", () => {
    const items = [{ newPath: "b.ts" }, { newPath: "a.ts" }];
    expect(filterPathItems(items, "").map((item) => item.newPath)).toEqual(["b.ts", "a.ts"]);
  });
});

describe("filterFiles (staging)", () => {
  const mk = (path: string, origPath?: string): FileChange => ({ path, origPath });
  const list: FileChange[] = [
    mk("src/App.tsx"),
    mk("src/App.test.tsx"),
    mk("docs/README.md"),
    mk("src/new.ts", "src/old.ts"),
  ];

  it("returns all for an empty query and empty exclude", () => {
    expect(filterFiles(list, "").map((f) => f.path)).toEqual(list.map((f) => f.path));
  });

  it("matches the query on path (case-insensitive)", () => {
    expect(filterFiles(list, "readme").map((f) => f.path)).toEqual(["docs/README.md"]);
  });

  it("drops paths containing an exclude substring", () => {
    const res = filterFiles(list, "", ".test");
    expect(res.map((f) => f.path)).toEqual(["src/App.tsx", "docs/README.md", "src/new.ts"]);
  });

  it("supports a whitespace/comma-separated exclude list and applies it after the query", () => {
    const res = filterFiles(list, "src", "test, docs");
    // query "src" → src/* 3件、exclude で .test を落とす（docs は元々 query に不一致）。
    expect(res.map((f) => f.path)).toEqual(["src/App.tsx", "src/new.ts"]);
  });

  it("excludes on the rename origPath too", () => {
    const res = filterFiles(list, "", "old.ts");
    expect(res.some((f) => f.path === "src/new.ts")).toBe(false);
  });
});

describe("isExcludedPath", () => {
  it("部分一致で除外する（大小無視）", () => {
    expect(isExcludedPath("src/ui/App.tsx", "ui")).toBe(true);
    expect(isExcludedPath("src/ui/App.tsx", "UI")).toBe(true);
    expect(isExcludedPath("src/lib/a.ts", "ui")).toBe(false);
  });

  it("空白/カンマ区切りで複数指定でき、どれかに当たれば除外", () => {
    expect(isExcludedPath("tests/a.test.ts", "node_modules test")).toBe(true);
    expect(isExcludedPath("src/a.ts", "node_modules, test")).toBe(false);
  });

  it("空指定は除外しない", () => {
    expect(isExcludedPath("any/path.ts", "")).toBe(false);
    expect(isExcludedPath("any/path.ts", "   ")).toBe(false);
    expect(isExcludedPath("any/path.ts", " , ")).toBe(false);
  });

  it("拡張子でも除外できる", () => {
    expect(isExcludedPath("a/b/c.meta", ".meta")).toBe(true);
  });
});

describe("isIncludedPath", () => {
  it("空指定ならすべて表示する", () => {
    expect(isIncludedPath("src/ui/App.tsx", "")).toBe(true);
  });

  it("空白/カンマ区切りの全条件を大小無視で要求する", () => {
    expect(isIncludedPath("src/ui/App.tsx", "SRC .tsx")).toBe(true);
    expect(isIncludedPath("src/ui/App.tsx", "src, test")).toBe(false);
  });
});
