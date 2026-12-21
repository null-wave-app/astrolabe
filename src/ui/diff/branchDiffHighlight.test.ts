import { describe, expect, it } from "vitest";

import {
  buildHighlightRegex,
  escapeRegExp,
  looksLikeStashBase,
  splitHighlight,
} from "./branchDiffHighlight";

describe("escapeRegExp", () => {
  it("escapes regex metacharacters", () => {
    expect(escapeRegExp("a.b*c(")).toBe("a\\.b\\*c\\(");
  });
});

describe("buildHighlightRegex", () => {
  it("returns null for empty / whitespace-only term", () => {
    expect(buildHighlightRegex("", false)).toBeNull();
    expect(buildHighlightRegex("   ", true)).toBeNull();
  });

  it("literal mode matches case-insensitively and escapes specials", () => {
    const re = buildHighlightRegex("a.b", false)!;
    expect(re).not.toBeNull();
    expect(re.flags).toContain("g");
    expect(re.flags).toContain("i");
    expect(re.test("A.B")).toBe(true);
    // ドットはリテラル: "axb" にはマッチしない。
    expect(buildHighlightRegex("a.b", false)!.test("axb")).toBe(false);
  });

  it("regex mode interprets the term as a pattern", () => {
    expect(buildHighlightRegex("a.b", true)!.test("axb")).toBe(true);
  });

  it("returns null (no crash) for an invalid regex", () => {
    expect(buildHighlightRegex("(", true)).toBeNull();
  });
});

describe("splitHighlight", () => {
  it("returns the whole string as one non-match segment when re is null", () => {
    expect(splitHighlight("hello", null)).toEqual([{ text: "hello", match: false }]);
  });

  it("returns the whole string when there is no match", () => {
    const re = buildHighlightRegex("zzz", false);
    expect(splitHighlight("hello", re)).toEqual([{ text: "hello", match: false }]);
  });

  it("splits around a literal match (case-insensitive)", () => {
    const re = buildHighlightRegex("lo", false);
    expect(splitHighlight("hello world", re)).toEqual([
      { text: "hel", match: false },
      { text: "lo", match: true },
      { text: " world", match: false },
    ]);
  });

  it("marks multiple occurrences", () => {
    const re = buildHighlightRegex("a", false);
    expect(splitHighlight("aba", re)).toEqual([
      { text: "a", match: true },
      { text: "b", match: false },
      { text: "a", match: true },
    ]);
  });

  it("does not hang on a zero-width regex", () => {
    const re = buildHighlightRegex("a*", true);
    // 空マッチを含んでも無限ループせず、非空マッチは拾う。
    const segs = splitHighlight("xaax", re);
    expect(segs.some((s) => s.match && s.text === "aa")).toBe(true);
    expect(segs.map((s) => s.text).join("")).toBe("xaax");
  });

  it("returns an empty-text segment for empty input", () => {
    const re = buildHighlightRegex("a", false);
    expect(splitHighlight("", re)).toEqual([{ text: "", match: false }]);
  });
});

describe("looksLikeStashBase", () => {
  it("detects stash@{n}^1", () => {
    expect(looksLikeStashBase("stash@{0}^1")).toBe(true);
    expect(looksLikeStashBase("stash@{12}^1")).toBe(true);
  });

  it("detects any ref containing stash@{", () => {
    expect(looksLikeStashBase("stash@{2}")).toBe(true);
    expect(looksLikeStashBase("refs/stash@{0}")).toBe(true);
  });

  it("is false for ordinary refs and nullish input", () => {
    expect(looksLikeStashBase("main")).toBe(false);
    expect(looksLikeStashBase("feature/stash-cleanup")).toBe(false);
    expect(looksLikeStashBase(null)).toBe(false);
    expect(looksLikeStashBase(undefined)).toBe(false);
    expect(looksLikeStashBase("")).toBe(false);
  });
});
