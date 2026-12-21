import { describe, expect, it } from "vitest";

import { classifyFfBranch } from "./BranchOpsModal";

describe("classifyFfBranch", () => {
  it("marks the current (HEAD) branch as non-selectable with a pull note", () => {
    expect(classifyFfBranch({ isHead: true, ahead: 0, behind: 3 })).toEqual({
      selectable: false,
      defaultChecked: false,
      reason: "現在のブランチは pull を使用",
    });
  });

  it("marks a diverged branch (ahead>0) as non-selectable and skipped", () => {
    expect(classifyFfBranch({ isHead: false, ahead: 2, behind: 5 })).toEqual({
      selectable: false,
      defaultChecked: false,
      reason: "分岐のためスキップ",
    });
  });

  it("pre-checks an FF-able branch that is behind", () => {
    expect(classifyFfBranch({ isHead: false, ahead: 0, behind: 4 })).toEqual({
      selectable: true,
      defaultChecked: true,
      reason: null,
    });
  });

  it("leaves an up-to-date branch selectable but unchecked", () => {
    expect(classifyFfBranch({ isHead: false, ahead: 0, behind: 0 })).toEqual({
      selectable: true,
      defaultChecked: false,
      reason: null,
    });
  });

  it("treats missing ahead/behind as 0 (selectable, unchecked)", () => {
    expect(classifyFfBranch({ isHead: false })).toEqual({
      selectable: true,
      defaultChecked: false,
      reason: null,
    });
  });

  it("prioritizes the HEAD reason over divergence", () => {
    expect(classifyFfBranch({ isHead: true, ahead: 3, behind: 0 }).reason).toBe(
      "現在のブランチは pull を使用",
    );
  });
});
