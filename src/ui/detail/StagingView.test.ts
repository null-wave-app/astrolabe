import { describe, expect, it } from "vitest";
import type { FileChange } from "../../domain/types";

import { buildPathTree } from "../diff/branchDiffTree";
import {
  applyAltFolderToggle,
  collapseAllDirs,
  destructivePaths,
  expandAllDirs,
  isDestructiveRepoCurrent,
  moveSelectionPaths,
} from "./StagingView";

describe("destructivePaths", () => {
  const files: FileChange[] = [
    { path: "tracked.txt", unstaged: "modified" },
    { path: "new.txt", unstaged: "untracked" },
    { path: "nested-repo", unstaged: "modified", embeddedRepository: true },
  ];

  it("keeps only tracked files for discard in a mixed selection", () => {
    expect(destructivePaths("discard", "tracked.txt", ["tracked.txt", "new.txt"], files)).toEqual([
      "tracked.txt",
    ]);
  });

  it("keeps only untracked files for delete in a mixed selection", () => {
    expect(destructivePaths("delete", "new.txt", ["tracked.txt", "new.txt"], files)).toEqual(["new.txt"]);
  });

  it("does not include stale paths or embedded repositories", () => {
    expect(destructivePaths("discard", "nested-repo", ["nested-repo", "gone.txt"], files)).toEqual([]);
  });

  it("falls back to the clicked path when it is not in the selection", () => {
    expect(destructivePaths("delete", "new.txt", ["tracked.txt"], files)).toEqual(["new.txt"]);
  });
});

describe("isDestructiveRepoCurrent", () => {
  it("rejects a changed or missing active repository", () => {
    expect(isDestructiveRepoCurrent("C:/work/repo", "C:/work/other")).toBe(false);
    expect(isDestructiveRepoCurrent("C:/work/repo", null)).toBe(false);
  });

  it("accepts the frozen repository while it remains active", () => {
    expect(isDestructiveRepoCurrent("C:/work/repo", "C:/work/repo")).toBe(true);
  });
});

describe("applyAltFolderToggle", () => {
  it("collapses the clicked folder and all descendant folders when currently expanded", () => {
    const tree = buildPathTree(["a/b/c.txt", "a/b/d/e.txt", "a/f.txt", "x/y.txt"]);
    const a = tree.find((n) => n.name === "a");
    if (!a || a.kind !== "dir") throw new Error("expected dir a");

    const result = applyAltFolderToggle(new Set(), a);
    // a とその配下の全フォルダ（a/b, a/b/d）が畳まれる。兄弟の x は対象外。
    expect([...result].sort()).toEqual(["a", "a/b", "a/b/d"]);
  });

  it("expands the clicked folder and all descendant folders when currently collapsed", () => {
    const tree = buildPathTree(["a/b/c.txt", "a/b/d/e.txt", "a/f.txt", "x/y.txt"]);
    const a = tree.find((n) => n.name === "a");
    if (!a || a.kind !== "dir") throw new Error("expected dir a");

    // 事前に a と関係ない x、それに a/b/d を畳んだ状態から始める。
    const before = new Set(["a", "a/b", "a/b/d", "x"]);
    const result = applyAltFolderToggle(before, a);
    // a 配下（a, a/b, a/b/d）はすべて展開（削除）される。x は無関係なので残る。
    expect([...result].sort()).toEqual(["x"]);
  });

  it("only affects the clicked subtree, leaving unrelated collapsed folders untouched", () => {
    const tree = buildPathTree(["a/b/c.txt", "x/y/z.txt"]);
    const x = tree.find((n) => n.name === "x");
    if (!x || x.kind !== "dir") throw new Error("expected dir x");

    const before = new Set(["a"]);
    const result = applyAltFolderToggle(before, x);
    expect([...result].sort()).toEqual(["a", "x", "x/y"]);
  });

  it("toggles a leaf folder (no nested dirs) as a single-element set", () => {
    const tree = buildPathTree(["a/b.txt"]);
    const a = tree.find((n) => n.name === "a");
    if (!a || a.kind !== "dir") throw new Error("expected dir a");

    expect([...applyAltFolderToggle(new Set(), a)]).toEqual(["a"]);
    expect([...applyAltFolderToggle(new Set(["a"]), a)]).toEqual([]);
  });
});

describe("collapseAllDirs / expandAllDirs", () => {
  it("全折りたたみはツリー内の全フォルダを集める（ファイルは含めない）", () => {
    const tree = buildPathTree(["a/b/c.txt", "a/f.txt", "x/y/z.txt", "top.txt"]);
    expect([...collapseAllDirs(tree)].sort()).toEqual(["a", "a/b", "x", "x/y"]);
  });

  it("フォルダが無い（ルート直下のファイルだけ）なら空集合", () => {
    expect([...collapseAllDirs(buildPathTree(["a.txt", "b.txt"]))]).toEqual([]);
  });

  it("全展開は空集合（既定＝展開のモデル）", () => {
    expect([...expandAllDirs()]).toEqual([]);
  });

  it("全折りたたみ→全展開で元に戻る", () => {
    const tree = buildPathTree(["a/b/c.txt"]);
    const collapsed = collapseAllDirs(tree);
    expect(collapsed.size).toBeGreaterThan(0);
    expect(expandAllDirs().size).toBe(0);
  });
});

describe("moveSelectionPaths", () => {
  const list = ["a", "b", "c", "d"];

  it("↓ で次の行、↑ で前の行に単独選択が移る", () => {
    const down = moveSelectionPaths(list, "b", "b", 1, false);
    expect(down).toEqual({ paths: new Set(["c"]), anchor: "c", focus: "c" });
    const up = moveSelectionPaths(list, "b", "b", -1, false);
    expect(up).toEqual({ paths: new Set(["a"]), anchor: "a", focus: "a" });
  });

  it("端では止まる（循環しない）", () => {
    expect(moveSelectionPaths(list, "a", "a", -1, false)?.focus).toBe("a");
    expect(moveSelectionPaths(list, "d", "d", 1, false)?.focus).toBe("d");
  });

  it("未選択からは ↓ で先頭、↑ で末尾に入る", () => {
    expect(moveSelectionPaths(list, null, null, 1, false)?.focus).toBe("a");
    expect(moveSelectionPaths(list, null, null, -1, false)?.focus).toBe("d");
  });

  it("Shift+↓ は anchor からの範囲に広がる", () => {
    const r = moveSelectionPaths(list, "b", "b", 1, true);
    expect([...(r?.paths ?? [])]).toEqual(["b", "c"]);
    expect(r?.anchor).toBe("b");
    expect(r?.focus).toBe("c");
  });

  it("Shift+↑ で anchor を越えると向きが反転して範囲が縮む/伸びる", () => {
    // anchor=c、現在 c から ↑ 2 回相当（c→b→a）を順に適用。
    let r = moveSelectionPaths(list, "c", "c", -1, true);
    expect([...(r?.paths ?? [])]).toEqual(["b", "c"]);
    r = moveSelectionPaths(list, r!.focus, r!.anchor, -1, true);
    expect([...(r?.paths ?? [])]).toEqual(["a", "b", "c"]);
    expect(r?.anchor).toBe("c");
  });

  it("anchor が今のリストに無ければ現在位置を起点にする（絞り込み後でも壊れない）", () => {
    const r = moveSelectionPaths(list, "b", "zzz", 1, true);
    expect([...(r?.paths ?? [])]).toEqual(["b", "c"]);
  });

  it("空リストでは null（何もしない）", () => {
    expect(moveSelectionPaths([], null, null, 1, false)).toBeNull();
  });
});
