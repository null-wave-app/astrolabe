import { describe, expect, it } from "vitest";

import {
  collapseAll,
  emptyBrowseTree,
  expandAll,
  isDirOpen,
  isWithin,
  toggleDir,
  toggleDirRecursive,
  type BrowseTreeState,
} from "./browseTree";

describe("isWithin", () => {
  it("treats the root ('') as ancestor of everything", () => {
    expect(isWithin("", "")).toBe(true);
    expect(isWithin("", "src")).toBe(true);
    expect(isWithin("", "src/ui/App.tsx")).toBe(true);
  });

  it("matches self and true descendants only (no prefix false-positives)", () => {
    expect(isWithin("src", "src")).toBe(true);
    expect(isWithin("src", "src/ui")).toBe(true);
    expect(isWithin("src", "src/ui/App.tsx")).toBe(true);
    // "src2" は "src" の子ではない（区切りが無いので前方一致だけでは真にしない）。
    expect(isWithin("src", "src2")).toBe(false);
    expect(isWithin("src/ui", "src")).toBe(false);
  });
});

describe("isDirOpen", () => {
  it("defaults every folder to closed", () => {
    const s = emptyBrowseTree();
    expect(isDirOpen("src", s)).toBe(false);
    expect(isDirOpen("src/ui", s)).toBe(false);
  });

  it("uses the self override when present", () => {
    const s: BrowseTreeState = { self: new Map([["src", true]]), cascade: new Map() };
    expect(isDirOpen("src", s)).toBe(true);
    // 子は開かない（self は単体のみ）。
    expect(isDirOpen("src/ui", s)).toBe(false);
  });

  it("applies a cascade to self and all descendants", () => {
    const s: BrowseTreeState = { self: new Map(), cascade: new Map([["src", true]]) };
    expect(isDirOpen("src", s)).toBe(true);
    expect(isDirOpen("src/ui", s)).toBe(true);
    expect(isDirOpen("src/ui/browse", s)).toBe(true);
    // サブツリー外には効かない。
    expect(isDirOpen("docs", s)).toBe(false);
  });

  it("lets the deepest cascade win (specific overrides general)", () => {
    const s: BrowseTreeState = {
      self: new Map(),
      cascade: new Map([
        ["", true],
        ["src/ui", false],
      ]),
    };
    expect(isDirOpen("src", s)).toBe(true); // ルートの全展開
    expect(isDirOpen("src/ui", s)).toBe(false); // より深い折りたたみが勝つ
    expect(isDirOpen("docs", s)).toBe(true);
  });

  it("lets a self override beat any cascade", () => {
    const s: BrowseTreeState = {
      self: new Map([["src/ui", false]]),
      cascade: new Map([["", true]]),
    };
    expect(isDirOpen("src/ui", s)).toBe(false);
    expect(isDirOpen("src", s)).toBe(true);
  });
});

describe("toggleDir (normal click)", () => {
  it("opens a closed folder without cascading to children", () => {
    const s = toggleDir(emptyBrowseTree(), "src");
    expect(isDirOpen("src", s)).toBe(true);
    expect(isDirOpen("src/ui", s)).toBe(false);
  });

  it("closes an open folder", () => {
    let s = toggleDir(emptyBrowseTree(), "src");
    s = toggleDir(s, "src");
    expect(isDirOpen("src", s)).toBe(false);
  });

  it("collapses a single folder that was opened by an ancestor's expand-all", () => {
    let s = expandAll();
    s = toggleDir(s, "src/ui");
    expect(isDirOpen("src/ui", s)).toBe(false);
    // 兄弟や親は全展開のまま。
    expect(isDirOpen("src", s)).toBe(true);
    expect(isDirOpen("docs", s)).toBe(true);
  });

  it("drops a stale cascade on the toggled folder so re-opening does not re-cascade", () => {
    let s = toggleDirRecursive(emptyBrowseTree(), "src"); // Alt: src 以下を全開
    expect(isDirOpen("src/ui", s)).toBe(true);
    s = toggleDir(s, "src"); // 通常クリックで src を閉じる
    expect(isDirOpen("src", s)).toBe(false);
    s = toggleDir(s, "src"); // もう一度開く
    expect(isDirOpen("src", s)).toBe(true);
    expect(isDirOpen("src/ui", s)).toBe(false); // 子は再波及しない
  });
});

describe("toggleDirRecursive (Alt+click)", () => {
  it("expands a subtree, covering not-yet-loaded descendants", () => {
    const s = toggleDirRecursive(emptyBrowseTree(), "src");
    expect(isDirOpen("src", s)).toBe(true);
    expect(isDirOpen("src/ui", s)).toBe(true);
    expect(isDirOpen("src/ui/browse", s)).toBe(true);
    expect(isDirOpen("docs", s)).toBe(false);
  });

  it("collapses a whole subtree", () => {
    let s = toggleDirRecursive(emptyBrowseTree(), "src"); // 全開
    s = toggleDirRecursive(s, "src"); // 全閉
    expect(isDirOpen("src", s)).toBe(false);
    expect(isDirOpen("src/ui", s)).toBe(false);
  });

  it("clears individual overrides inside the subtree it takes over", () => {
    let s: BrowseTreeState = {
      self: new Map([["src/ui", false]]),
      cascade: new Map([["src/ui/browse", true]]),
    };
    s = toggleDirRecursive(s, "src"); // src 以下を一律に開き、内側の個別指定は消える
    expect(isDirOpen("src/ui", s)).toBe(true);
    expect(isDirOpen("src/ui/browse", s)).toBe(true);
    expect(s.self.size).toBe(0);
    expect([...s.cascade.keys()]).toEqual(["src"]);
  });

  it("collapses a subtree even while an ancestor expand-all is active", () => {
    let s = expandAll();
    s = toggleDirRecursive(s, "src"); // src 以下だけ畳む
    expect(isDirOpen("src", s)).toBe(false);
    expect(isDirOpen("src/ui", s)).toBe(false);
    expect(isDirOpen("docs", s)).toBe(true); // 他は全展開のまま
  });
});

describe("expandAll / collapseAll", () => {
  it("expandAll opens every folder via a single root cascade", () => {
    const s = expandAll();
    expect(isDirOpen("", s)).toBe(true);
    expect(isDirOpen("a/b/c/d", s)).toBe(true);
  });

  it("collapseAll clears everything back to closed", () => {
    const s = collapseAll();
    expect(s.self.size).toBe(0);
    expect(s.cascade.size).toBe(0);
    expect(isDirOpen("src", s)).toBe(false);
  });
});
