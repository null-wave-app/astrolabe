import { describe, expect, it } from "vitest";

import type { FileDiff } from "../../domain/diff";
import { buildBranchDiffTarget } from "./diffTarget";

function file(partial: Partial<FileDiff> & Pick<FileDiff, "newPath" | "status">): FileDiff {
  return {
    isBinary: false,
    omitted: false,
    hunks: [],
    ...partial,
  };
}

// 新セマンティクス: original = base(比較元/左), modified = compare(比較先/右)。
// diff は from=base, to=compare なので oldPath=base 側パス, newPath=compare 側パス。
describe("buildBranchDiffTarget", () => {
  it("maps original->base(left) and modified->compare(right) for a modified file", () => {
    const t = buildBranchDiffTarget(
      file({ oldPath: "src/a.ts", newPath: "src/a.ts", status: "modified" }),
      "base-sha",
      "compare-branch",
    );
    expect(t.originalRef).toEqual({ kind: "commit", id: "base-sha" });
    expect(t.modifiedRef).toEqual({ kind: "commit", id: "compare-branch" });
    expect(t.originalPath).toBe("src/a.ts");
    expect(t.modifiedPath).toBe("src/a.ts");
    expect(t.path).toBe("src/a.ts");
  });

  it("nulls the original(base) side for an added file (no base version)", () => {
    const t = buildBranchDiffTarget(
      file({ newPath: "src/new.ts", status: "added" }),
      "base-sha",
      "compare-branch",
    );
    expect(t.originalRef).toBeNull();
    expect(t.modifiedRef).toEqual({ kind: "commit", id: "compare-branch" });
  });

  it("nulls the modified(compare) side for a deleted file (no compare version)", () => {
    const t = buildBranchDiffTarget(
      file({ oldPath: "src/gone.ts", newPath: "src/gone.ts", status: "deleted" }),
      "base-sha",
      "compare-branch",
    );
    expect(t.originalRef).toEqual({ kind: "commit", id: "base-sha" });
    expect(t.modifiedRef).toBeNull();
  });

  it("uses oldPath for the original side of a renamed file", () => {
    const t = buildBranchDiffTarget(
      file({ oldPath: "src/old.ts", newPath: "src/new.ts", status: "renamed" }),
      "base-sha",
      "compare-branch",
    );
    expect(t.originalPath).toBe("src/old.ts");
    expect(t.modifiedPath).toBe("src/new.ts");
    expect(t.originalRef).toEqual({ kind: "commit", id: "base-sha" });
    expect(t.modifiedRef).toEqual({ kind: "commit", id: "compare-branch" });
  });
});
