import { describe, expect, it } from "vitest";

import { filterBranchesByQuery } from "./FanoutMergeDialog";

describe("filterBranchesByQuery", () => {
  const branches = [
    { name: "main" },
    { name: "feature/login" },
    { name: "origin/feature/login" },
    { name: "release/1.0" },
  ];

  it("returns all branches unchanged when the query is empty", () => {
    expect(filterBranchesByQuery(branches, "")).toEqual(branches);
  });

  it("returns all branches unchanged when the query is only whitespace", () => {
    expect(filterBranchesByQuery(branches, "   ")).toEqual(branches);
  });

  it("filters by case-insensitive substring match", () => {
    expect(filterBranchesByQuery(branches, "LOGIN")).toEqual([
      { name: "feature/login" },
      { name: "origin/feature/login" },
    ]);
  });

  it("matches on path segments, not just the leaf name", () => {
    expect(filterBranchesByQuery(branches, "release/1")).toEqual([{ name: "release/1.0" }]);
  });

  it("returns an empty array when nothing matches", () => {
    expect(filterBranchesByQuery(branches, "no-such-branch")).toEqual([]);
  });
});
