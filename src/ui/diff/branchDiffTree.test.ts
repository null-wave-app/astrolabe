import { describe, expect, it } from "vitest";

import type { FileDiff } from "../../domain/diff";
import { buildPathTree, collectDirPaths, countDiffLines } from "./branchDiffTree";

describe("buildPathTree", () => {
  it("nests files under their directory chain", () => {
    const tree = buildPathTree(["src/ui/App.tsx", "src/ui/Foo.tsx", "README.md"]);
    // ディレクトリ（src）が先、ファイル（README.md）が後。
    expect(tree.map((n) => n.name)).toEqual(["src", "README.md"]);

    const src = tree[0];
    expect(src.kind).toBe("dir");
    if (src.kind !== "dir") throw new Error("expected dir");
    expect(src.path).toBe("src");

    const ui = src.children[0];
    expect(ui.kind).toBe("dir");
    if (ui.kind !== "dir") throw new Error("expected dir");
    expect(ui.path).toBe("src/ui");
    // ファイルは名前順（App.tsx < Foo.tsx）。
    expect(ui.children.map((n) => n.name)).toEqual(["App.tsx", "Foo.tsx"]);
    expect(ui.children[0]).toMatchObject({ kind: "file", path: "src/ui/App.tsx" });
  });

  it("handles a root-level file with no slash", () => {
    const tree = buildPathTree(["main.rs"]);
    expect(tree).toEqual([{ kind: "file", name: "main.rs", path: "main.rs" }]);
  });

  it("reuses shared directory nodes instead of duplicating them", () => {
    const tree = buildPathTree(["a/b/c.txt", "a/b/d.txt", "a/e.txt"]);
    expect(tree).toHaveLength(1);
    const a = tree[0];
    if (a.kind !== "dir") throw new Error("expected dir");
    // a の子は dir(b) が先、file(e.txt) が後。
    expect(a.children.map((n) => `${n.kind}:${n.name}`)).toEqual(["dir:b", "file:e.txt"]);
  });
});

describe("collectDirPaths", () => {
  it("returns every directory path (for expand-all)", () => {
    const tree = buildPathTree(["a/b/c.txt", "a/e.txt", "x/y.txt"]);
    expect(collectDirPaths(tree).sort()).toEqual(["a", "a/b", "x"]);
  });

  it("returns nothing when there are only root files", () => {
    const tree = buildPathTree(["a.txt", "b.txt"]);
    expect(collectDirPaths(tree)).toEqual([]);
  });
});

describe("countDiffLines", () => {
  it("counts add/del lines across all hunks, ignoring context", () => {
    const file: FileDiff = {
      newPath: "foo.ts",
      status: "modified",
      isBinary: false,
      omitted: false,
      hunks: [
        {
          oldStart: 1,
          oldLines: 2,
          newStart: 1,
          newLines: 3,
          lines: [
            { kind: "context", content: "a" },
            { kind: "add", content: "b" },
            { kind: "del", content: "c" },
            { kind: "add", content: "d" },
          ],
        },
      ],
    };
    expect(countDiffLines(file)).toEqual({ adds: 2, dels: 1 });
  });
});
