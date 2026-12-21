import { describe, expect, it } from "vitest";

import type { FileChange } from "../../domain/types";
import { buildStashFileRows } from "./StashCreateModal";

function fc(partial: Partial<FileChange> & { path: string }): FileChange {
  return { origPath: undefined, staged: undefined, unstaged: undefined, similarity: undefined, ...partial };
}

describe("buildStashFileRows", () => {
  it("marks a plain unstaged modification as tracked (not untracked, not staged)", () => {
    const unstaged: FileChange[] = [fc({ path: "src/a.ts", unstaged: "modified" })];
    expect(buildStashFileRows([], unstaged)).toEqual([
      { path: "src/a.ts", untracked: false, staged: false },
    ]);
  });

  it("marks a fully staged file as staged", () => {
    const staged: FileChange[] = [fc({ path: "src/b.ts", staged: "added" })];
    expect(buildStashFileRows(staged, [])).toEqual([
      { path: "src/b.ts", untracked: false, staged: true },
    ]);
  });

  it("marks an untracked file (from the unstaged array) as untracked", () => {
    const unstaged: FileChange[] = [fc({ path: "new.txt", unstaged: "untracked" })];
    expect(buildStashFileRows([], unstaged)).toEqual([
      { path: "new.txt", untracked: true, staged: false },
    ]);
  });

  it("dedupes a partially-staged file appearing in both staged and unstaged arrays", () => {
    const staged: FileChange[] = [fc({ path: "src/c.ts", staged: "modified", unstaged: "modified" })];
    const unstaged: FileChange[] = [fc({ path: "src/c.ts", staged: "modified", unstaged: "modified" })];
    expect(buildStashFileRows(staged, unstaged)).toEqual([
      { path: "src/c.ts", untracked: false, staged: true },
    ]);
  });

  it("sorts rows by path", () => {
    const unstaged: FileChange[] = [
      fc({ path: "z.ts", unstaged: "modified" }),
      fc({ path: "a.ts", unstaged: "modified" }),
    ];
    expect(buildStashFileRows([], unstaged).map((r) => r.path)).toEqual(["a.ts", "z.ts"]);
  });

  it("returns an empty array for a clean working tree", () => {
    expect(buildStashFileRows([], [])).toEqual([]);
  });
});
