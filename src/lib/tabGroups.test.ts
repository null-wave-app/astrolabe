import { describe, expect, it, vi } from "vitest";

import {
  assignColorIndices,
  autoGroupColor,
  computeTabLayout,
  groupColor,
  moveGroupRun,
  moveItem,
  moveTab,
  nextColorIndex,
  normalizeContiguity,
  normalizeTabGroupAssignmentsForPaths,
  reconcileTabGroupAssignments,
  resolveDrop,
  resolveDropHint,
  insertRepoTabWithGroup,
  effectiveGroupId,
  type DragSrc,
  type DropTgt,
} from "./tabGroups";

describe("autoGroupColor (colorIndex 安定キー, base 色相をスキップ)", () => {
  it("rotates hue by (colorIndex+1)*55 so the base hue itself is skipped", () => {
    expect(autoGroupColor(0, 40, true)).toBe("hsl(95 55% 62%)"); // 40 + 1*55
    expect(autoGroupColor(1, 40, true)).toBe("hsl(150 55% 62%)"); // 40 + 2*55
    expect(autoGroupColor(2, 40, true)).toBe("hsl(205 55% 62%)"); // 40 + 3*55
  });

  it("wraps hue into [0,360)", () => {
    // 40 + 7*55 = 425 → 65
    expect(autoGroupColor(6, 40, true)).toBe("hsl(65 55% 62%)");
  });

  it("uses a darker lightness for light mode", () => {
    expect(autoGroupColor(0, 40, false)).toBe("hsl(95 55% 42%)");
  });
});

describe("groupColor (colorIndex ベース)", () => {
  it("returns the explicit color when set", () => {
    expect(groupColor({ color: "#88aaff", colorIndex: 3 })).toBe("#88aaff");
  });

  it("falls back to the colorIndex auto color when no explicit color", () => {
    expect(groupColor({ color: undefined, colorIndex: 0 }, { baseHue: 40, dark: true })).toBe(
      "hsl(95 55% 62%)",
    );
    // 色は colorIndex 依存＝並び順に依存しない（並べ替えても同じ）。
    expect(groupColor({ colorIndex: 1 }, { baseHue: 40, dark: true })).toBe("hsl(150 55% 62%)");
  });
});

describe("nextColorIndex / assignColorIndices (色キーの採番・移行)", () => {
  it("nextColorIndex = max(existing)+1, 0 when empty", () => {
    expect(nextColorIndex([])).toBe(0);
    expect(nextColorIndex([{ colorIndex: 0 }, { colorIndex: 2 }])).toBe(3);
    expect(nextColorIndex([{}, {}])).toBe(0); // 全欠け → 0
  });
  it("fills missing colorIndex keeping existing ones fixed", () => {
    const migrated = assignColorIndices([
      { id: "a", name: "A", collapsed: false }, // 欠け → 0
      { id: "b", name: "B", collapsed: false, colorIndex: 5 }, // 既存維持
      { id: "c", name: "C", collapsed: false }, // 欠け → 1
    ]);
    expect(migrated.map((g) => g.colorIndex)).toEqual([0, 5, 1]);
  });
});

describe("reconcileTabGroupAssignments", () => {
  it("keeps historical assignments and drops only references to deleted groups", () => {
    expect(
      reconcileTabGroupAssignments(
        { saved: "G", recent: "G", old: "G", missingGroup: "NOPE" },
        new Set(["saved", "recent"]),
        new Set(["G"]),
      ),
    ).toEqual({ saved: "G", recent: "G", old: "G" });
  });

  it("does not mutate group definitions when no members remain", () => {
    const groups = new Set(["G"]);
    expect(reconcileTabGroupAssignments({ old: "G" }, new Set(), groups)).toEqual({ old: "G" });
    expect(groups).toEqual(new Set(["G"]));
  });

  it("matches slash/case variants using the repository path key", () => {
    expect(
      reconcileTabGroupAssignments(
        { "C:\\Work\\Repo": "G" },
        new Set(["C:/Work/Repo"]),
        new Set(["G"]),
      ),
    ).toEqual({ "C:\\Work\\Repo": "G" });
  });
});

describe("path-normalized group restoration", () => {
  it("resolves an assignment when slash/case differs", () => {
    vi.stubGlobal("navigator", { platform: "Win32" });
    try {
      expect(effectiveGroupId("C:/Work/Repo", { "c:\\work\\repo": "G" }, new Set(["G"]))).toBe("G");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("canonicalizes the assignment key to the restored tab path", () => {
    expect(
      normalizeTabGroupAssignmentsForPaths(
        ["u", "C:/Work/Repo"],
        { "C:\\Work\\Repo": "G", "recent": "G" },
        new Set(["G"]),
      ),
    ).toEqual({
      repoTabs: ["u", "C:/Work/Repo"],
      assignments: { "C:/Work/Repo": "G", recent: "G" },
    });
  });

  it("inserts a reopened assigned repo at the end of its existing group run", () => {
    expect(
      insertRepoTabWithGroup(
        ["outside", "g1", "g2", "tail"],
        { g1: "G", g2: "G", "C:\\Work\\Repo": "G" },
        "C:/Work/Repo",
        new Set(["G"]),
      ),
    ).toEqual({
      repoTabs: ["outside", "g1", "g2", "C:/Work/Repo", "tail"],
      assignments: { g1: "G", g2: "G", "C:/Work/Repo": "G" },
    });
  });

  it("deduplicates restored tabs that differ only by path spelling", () => {
    expect(
      normalizeTabGroupAssignmentsForPaths(
        ["C:/Work/Repo", "C:\\Work\\Repo", "tail"],
        { "C:\\Work\\Repo": "G" },
        new Set(["G"]),
      ).repoTabs,
    ).toEqual(["C:/Work/Repo", "tail"]);
  });
});

describe("moveItem", () => {
  it("moves an item forward", () => {
    expect(moveItem(["a", "b", "c", "d"], 1, 3)).toEqual(["a", "c", "d", "b"]);
  });
  it("moves an item backward", () => {
    expect(moveItem(["a", "b", "c", "d"], 2, 0)).toEqual(["c", "a", "b", "d"]);
  });
  it("is a no-op for from===to or out-of-range (returns a copy)", () => {
    const src = ["a", "b", "c"];
    expect(moveItem(src, 1, 1)).toEqual(["a", "b", "c"]);
    expect(moveItem(src, -1, 2)).toEqual(["a", "b", "c"]);
    expect(moveItem(src, 0, 9)).toEqual(["a", "b", "c"]);
    expect(moveItem(src, 0, 1)).not.toBe(src);
  });
});

const G = new Set(["G", "G2"]);

describe("computeTabLayout (連続ラン + 境界スペース)", () => {
  it("shares one insertion target between adjacent collapsed groups", () => {
    const items = computeTabLayout(["a", "b"], { a: "G", b: "G2" }, G, new Set(G));
    expect(items.map((item) => item.kind)).toEqual([
      "space", "groupHeader", "space", "groupHeader", "space",
    ]);
    expect(items[2]).toMatchObject({ edge: "right", runEnd: 1 });
  });
  it("emits left/right space around each run, header, then tabs; ungrouped inline", () => {
    const items = computeTabLayout(["a", "b", "c", "d"], { b: "G", c: "G" }, G);
    expect(items.map((i) => i.kind)).toEqual([
      "tab", // a
      "space", // G left edge
      "groupHeader",
      "tab", // b
      "tab", // c
      "space", // G right edge
      "tab", // d
    ]);
    expect(items[1]).toEqual({ kind: "space", groupId: "G", edge: "left", runStart: 1, runEnd: 3 });
    expect(items[5]).toEqual({ kind: "space", groupId: "G", edge: "right", runStart: 1, runEnd: 3 });
  });
  it("collapsed run shows header (＋境界スペース) only, tabs skipped", () => {
    const items = computeTabLayout(["a", "b"], { a: "G", b: "G" }, G, new Set(["G"]));
    expect(items.map((i) => i.kind)).toEqual(["space", "groupHeader", "space"]);
    expect(items[1]).toEqual({ kind: "groupHeader", groupId: "G", runStart: 0, count: 2, collapsed: true });
  });
  it("ungrouped tab can sit between two groups", () => {
    const items = computeTabLayout(["a", "u", "b"], { a: "G", b: "G2" }, G);
    // G(run) ... u(未分類) ... G2(run)
    const u = items.find((i) => i.kind === "tab" && i.repoPath === "u");
    expect(u).toEqual({ kind: "tab", repoPath: "u", index: 1, groupId: null });
  });

  it("非連続な同一グループでも見出しは初出の1回だけ（重複防御）", () => {
    // 旧データ: G が連続していない（a=G, b=null, c=G）→ 見出しは1回だけ。
    const items = computeTabLayout(["a", "b", "c"], { a: "G", c: "G" }, G);
    const headers = items.filter((i) => i.kind === "groupHeader");
    expect(headers).toHaveLength(1);
    expect(headers[0]).toMatchObject({ kind: "groupHeader", groupId: "G" });
    // 2 回目の G ラン(c)は header 無しでタブだけ継続表示。
    const cTab = items.find((i) => i.kind === "tab" && i.repoPath === "c");
    expect(cTab).toMatchObject({ kind: "tab", groupId: "G" });
    // space も初出の 1 回だけ（React key 重複防止）。
    expect(items.filter((i) => i.kind === "space" && i.edge === "left")).toHaveLength(1);
  });

  it("非文字列（壊れた/stale）エントリはスキップして落ちない", () => {
    const dirty = ["a", undefined as unknown as string, "b"];
    const items = computeTabLayout(dirty, {}, G);
    expect(items.map((i) => (i.kind === "tab" ? i.repoPath : i.kind))).toEqual(["a", "b"]);
  });
});

describe("normalizeContiguity", () => {
  it("pulls split group members contiguous at first appearance", () => {
    expect(normalizeContiguity(["a", "b", "c"], { a: "G", c: "G" }, G)).toEqual(["a", "c", "b"]);
    expect(normalizeContiguity(["a", "b", "c", "d"], { b: "G", d: "G" }, G)).toEqual([
      "a",
      "b",
      "d",
      "c",
    ]);
  });
});

describe("moveTab (assign + reposition, 連続維持)", () => {
  it("joins a group and stays contiguous", () => {
    const r = moveTab(["x", "g1", "g2"], { g1: "G", g2: "G" }, "x", 1, "G", G);
    expect(r.assignments).toEqual({ x: "G", g1: "G", g2: "G" });
    expect(r.repoTabs).toEqual(["x", "g1", "g2"]);
  });
  it("ungroups a middle tab by pushing it out of the run", () => {
    const r = moveTab(["g1", "g2", "g3"], { g1: "G", g2: "G", g3: "G" }, "g2", 1, null, G);
    expect(r.assignments).toEqual({ g1: "G", g3: "G" });
    // g2 が未分類化 → ランの外へ（g1,g3 は連続を保つ）
    expect(r.repoTabs).toEqual(["g1", "g3", "g2"]);
  });
});

describe("moveGroupRun", () => {
  it("moves the whole run to the target position", () => {
    const out = moveGroupRun(["g1", "g2", "u", "h"], { g1: "G", g2: "G", h: "G2" }, "G", 4, G);
    expect(out).toEqual(["u", "h", "g1", "g2"]);
  });
});

describe("resolveDrop / resolveDropHint (全マトリクスセル)", () => {
  const tabSrc: DragSrc = { kind: "tab", repoPath: "p" };
  const grpSrc: DragSrc = { kind: "group", groupId: "G" };
  const tgtTabG: DropTgt = { kind: "tab", index: 3, groupId: "G2" };
  const tgtTabU: DropTgt = { kind: "tab", index: 3, groupId: null };
  const tgtHeader: DropTgt = { kind: "groupHeader", groupId: "G2", runStart: 2 };
  const tgtHeaderSelf: DropTgt = { kind: "groupHeader", groupId: "G", runStart: 2 };
  const tgtSpace: DropTgt = { kind: "space", leftIndex: 5, rightIndex: 7 };

  it("tab × tab(group): left=前(index) / right=後(index+1), 所属は tgt のグループ", () => {
    expect(resolveDrop(tabSrc, tgtTabG, "left")).toEqual({ type: "moveTab", repoPath: "p", toIndex: 3, groupId: "G2" });
    expect(resolveDrop(tabSrc, tgtTabG, "right")).toEqual({ type: "moveTab", repoPath: "p", toIndex: 4, groupId: "G2" });
    // 既定 half は left（前）。
    expect(resolveDrop(tabSrc, tgtTabG)).toEqual({ type: "moveTab", repoPath: "p", toIndex: 3, groupId: "G2" });
  });
  it("tab × tab(ungrouped): 前/後で index/index+1、未分類のまま", () => {
    expect(resolveDrop(tabSrc, tgtTabU, "left")).toEqual({ type: "moveTab", repoPath: "p", toIndex: 3, groupId: null });
    expect(resolveDrop(tabSrc, tgtTabU, "right")).toEqual({ type: "moveTab", repoPath: "p", toIndex: 4, groupId: null });
  });
  it("tab × groupHeader → moveTab into group at run start (half 無視)", () => {
    expect(resolveDrop(tabSrc, tgtHeader, "left")).toEqual({ type: "moveTab", repoPath: "p", toIndex: 2, groupId: "G2" });
    expect(resolveDrop(tabSrc, tgtHeader, "right")).toEqual({ type: "moveTab", repoPath: "p", toIndex: 2, groupId: "G2" });
  });
  it("tab × space(half) → moveTab ungrouped at the half's index (吸い込まれない)", () => {
    expect(resolveDrop(tabSrc, tgtSpace, "left")).toEqual({ type: "moveTab", repoPath: "p", toIndex: 5, groupId: null });
    expect(resolveDrop(tabSrc, tgtSpace, "right")).toEqual({ type: "moveTab", repoPath: "p", toIndex: 7, groupId: null });
  });
  it("group × tab: 前/後で index/index+1 へラン移動", () => {
    expect(resolveDrop(grpSrc, tgtTabG, "left")).toEqual({ type: "moveGroupRun", groupId: "G", toIndex: 3 });
    expect(resolveDrop(grpSrc, tgtTabG, "right")).toEqual({ type: "moveGroupRun", groupId: "G", toIndex: 4 });
  });
  it("group × groupHeader(other) → moveGroupRun; self → noop", () => {
    expect(resolveDrop(grpSrc, tgtHeader)).toEqual({ type: "moveGroupRun", groupId: "G", toIndex: 2 });
    expect(resolveDrop(grpSrc, tgtHeaderSelf)).toEqual({ type: "noop" });
  });
  it("group × space(half) → moveGroupRun to the half's index", () => {
    expect(resolveDrop(grpSrc, tgtSpace, "left")).toEqual({ type: "moveGroupRun", groupId: "G", toIndex: 5 });
    expect(resolveDrop(grpSrc, tgtSpace, "right")).toEqual({ type: "moveGroupRun", groupId: "G", toIndex: 7 });
  });

  it("hints cover each cell with a single highlight kind (tab は half を運ぶ)", () => {
    expect(resolveDropHint(tabSrc, tgtTabG, "left")).toEqual({ type: "tabInsert", index: 3, half: "left", groupId: "G2" });
    expect(resolveDropHint(tabSrc, tgtTabG, "right")).toEqual({ type: "tabInsert", index: 3, half: "right", groupId: "G2" });
    expect(resolveDropHint(tabSrc, tgtHeader)).toEqual({ type: "groupTarget", groupId: "G2" });
    expect(resolveDropHint(tabSrc, tgtSpace, "left")).toEqual({ type: "space", atIndex: 5, half: "left" });
    expect(resolveDropHint(tabSrc, tgtSpace, "right")).toEqual({ type: "space", atIndex: 7, half: "right" });
    // group src が tab へ: 挿入線は出すが所属は付けない（groupId: null）。
    expect(resolveDropHint(grpSrc, tgtTabG, "right")).toEqual({ type: "tabInsert", index: 3, half: "right", groupId: null });
    expect(resolveDropHint(grpSrc, tgtHeader)).toEqual({ type: "groupTarget", groupId: "G2" });
    expect(resolveDropHint(grpSrc, tgtHeaderSelf)).toEqual({ type: "none" });
    expect(resolveDropHint(grpSrc, tgtSpace, "right")).toEqual({ type: "space", atIndex: 7, half: "right" });
  });
});
