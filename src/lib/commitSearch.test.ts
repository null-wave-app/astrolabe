import { describe, expect, it } from "vitest";

import {
  EMPTY_COMMIT_SEARCH_INPUT,
  hasActiveCommitSearch,
  toCommitSearchFilters,
  type CommitSearchInput,
} from "./commitSearch";

/** テスト用に EMPTY をベースに一部だけ差し替えるヘルパ。 */
function input(patch: Partial<CommitSearchInput>): CommitSearchInput {
  return { ...EMPTY_COMMIT_SEARCH_INPUT, ...patch };
}

describe("toCommitSearchFilters — normalizing raw search input", () => {
  it("trims whitespace and converts blank fields to undefined", () => {
    expect(toCommitSearchFilters(input({ message: "  fix bug  ", author: "", path: "   " }))).toEqual({
      grep: "fix bug",
      author: undefined,
      path: undefined,
      since: undefined,
      until: undefined,
      pickaxe: undefined,
      pickaxeMode: undefined,
      follow: undefined,
      regex: undefined,
    });
  });

  it("passes through message/author/path when populated", () => {
    const f = toCommitSearchFilters(input({ message: "wip", author: "alice", path: "src/foo.ts" }));
    expect(f.grep).toBe("wip");
    expect(f.author).toBe("alice");
    expect(f.path).toBe("src/foo.ts");
  });

  it("maps since/until (free text) through untouched after trimming", () => {
    const f = toCommitSearchFilters(input({ since: " 2024-01-01 ", until: "2 weeks ago" }));
    expect(f.since).toBe("2024-01-01");
    expect(f.until).toBe("2 weeks ago");
  });

  it("empty input produces an all-undefined filter", () => {
    expect(toCommitSearchFilters(EMPTY_COMMIT_SEARCH_INPUT)).toEqual({
      grep: undefined,
      author: undefined,
      path: undefined,
      since: undefined,
      until: undefined,
      pickaxe: undefined,
      pickaxeMode: undefined,
      follow: undefined,
      regex: undefined,
    });
  });

  describe("regex (modifier for grep/author/pickaxe)", () => {
    it("carries regex=true when a matching main condition is present", () => {
      expect(toCommitSearchFilters(input({ message: "fix", regex: true })).regex).toBe(true);
      expect(toCommitSearchFilters(input({ author: "alice", regex: true })).regex).toBe(true);
      expect(toCommitSearchFilters(input({ pickaxe: "TODO", regex: true })).regex).toBe(true);
    });

    it("drops regex when no grep/author/pickaxe is present (modifier is meaningless alone)", () => {
      expect(toCommitSearchFilters(input({ regex: true })).regex).toBeUndefined();
      // path/since alone don't enable regex either (regex only affects grep/author/pickaxe).
      expect(toCommitSearchFilters(input({ path: "src/foo.ts", regex: true })).regex).toBeUndefined();
    });

    it("leaves regex undefined when unchecked", () => {
      expect(toCommitSearchFilters(input({ message: "fix", regex: false })).regex).toBeUndefined();
    });
  });

  describe("pickaxe + pickaxeMode", () => {
    it("carries the mode only when a pickaxe term is present (default addRemove)", () => {
      const f = toCommitSearchFilters(input({ pickaxe: "TODO" }));
      expect(f.pickaxe).toBe("TODO");
      expect(f.pickaxeMode).toBe("addRemove");
    });

    it("carries mode=modify when selected with a term", () => {
      const f = toCommitSearchFilters(input({ pickaxe: "TODO", pickaxeMode: "modify" }));
      expect(f.pickaxe).toBe("TODO");
      expect(f.pickaxeMode).toBe("modify");
    });

    it("drops the mode when the term is blank (modifier is meaningless alone)", () => {
      const f = toCommitSearchFilters(input({ pickaxe: "   ", pickaxeMode: "modify" }));
      expect(f.pickaxe).toBeUndefined();
      expect(f.pickaxeMode).toBeUndefined();
    });
  });

  describe("follow", () => {
    it("passes follow=true only when a path is also present", () => {
      const f = toCommitSearchFilters(input({ path: "src/foo.ts", follow: true }));
      expect(f.follow).toBe(true);
    });

    it("drops follow when there is no path (modifier is meaningless alone)", () => {
      const f = toCommitSearchFilters(input({ follow: true }));
      expect(f.follow).toBeUndefined();
    });

    it("leaves follow undefined when unchecked", () => {
      const f = toCommitSearchFilters(input({ path: "src/foo.ts", follow: false }));
      expect(f.follow).toBeUndefined();
    });
  });
});

describe("hasActiveCommitSearch — whether any narrowing filter is applied", () => {
  it("is false when all fields are undefined", () => {
    expect(hasActiveCommitSearch({})).toBe(false);
    expect(
      hasActiveCommitSearch({ grep: undefined, author: undefined, path: undefined }),
    ).toBe(false);
  });

  it("is true for each primary narrowing field", () => {
    expect(hasActiveCommitSearch({ grep: "fix" })).toBe(true);
    expect(hasActiveCommitSearch({ author: "bob" })).toBe(true);
    expect(hasActiveCommitSearch({ path: "src/" })).toBe(true);
    expect(hasActiveCommitSearch({ since: "2024-01-01" })).toBe(true);
    expect(hasActiveCommitSearch({ until: "yesterday" })).toBe(true);
    expect(hasActiveCommitSearch({ pickaxe: "TODO" })).toBe(true);
  });

  it("is false for modifier-only filters (mode/follow/regex do not narrow on their own)", () => {
    expect(hasActiveCommitSearch({ pickaxeMode: "modify" })).toBe(false);
    expect(hasActiveCommitSearch({ follow: true })).toBe(false);
    expect(hasActiveCommitSearch({ regex: true })).toBe(false);
  });

  it("round-trips: an all-cleared input yields no active search", () => {
    expect(hasActiveCommitSearch(toCommitSearchFilters(EMPTY_COMMIT_SEARCH_INPUT))).toBe(false);
  });
});
