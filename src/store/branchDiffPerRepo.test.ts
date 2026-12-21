import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  EMPTY_BRANCH_DIFF_REPO_STATE,
  swapBranchDiffState,
  useAppStore,
  type BranchDiffRepoState,
} from "./app";

function state(source: string): BranchDiffRepoState {
  return {
    source,
    target: `${source}-target`,
    applied: { source, target: `${source}-target`, mergeBase: true },
    mergeBase: true,
    selectedPath: `${source}.ts`,
    fileFilter: source,
    scrollTop: 123,
  };
}

describe("swapBranchDiffState", () => {
  it("keeps branch-diff work isolated when switching repos and restores it on return", () => {
    const repoA = "C:\\repos\\a";
    const repoB = "C:\\repos\\b";
    const a = state("main");

    const toB = swapBranchDiffState({}, repoA, a, repoB);
    expect(toB.byRepo[repoA]).toEqual(a);
    expect(toB.next).toEqual(EMPTY_BRANCH_DIFF_REPO_STATE);

    const b = state("release");
    const backToA = swapBranchDiffState(toB.byRepo, repoB, b, repoA);
    expect(backToA.byRepo[repoB]).toEqual(b);
    expect(backToA.next).toEqual(a);
  });

  it("does not create a snapshot when the active repo is unchanged", () => {
    const current = state("feature");
    const byRepo = { "C:\\repos\\other": state("other") };

    const result = swapBranchDiffState(byRepo, "C:\\repos\\a", current, "C:\\repos\\a");

    expect(result.byRepo).toBe(byRepo);
    expect(result.next).toBe(current);
  });

  it("restores a repo snapshot across path separator and case differences", () => {
    vi.stubGlobal("navigator", { platform: "Win32" });
    try {
      const saved = state("main");
      const result = swapBranchDiffState(
        { "C:\\repos\\a": saved },
        "C:\\repos\\b",
        state("release"),
        "c:/REPOS/a",
      );

      expect(result.next).toBe(saved);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("branch diff per-repo store state", () => {
  const original = useAppStore.getState();

  beforeEach(() => {
    useAppStore.setState({
      repoPath: null,
      repoTabs: [],
      branchDiffOpen: false,
      branchDiffSource: null,
      branchDiffTarget: null,
      branchDiffApplied: null,
      branchDiffMergeBase: false,
      branchDiffSelectedPath: null,
      branchDiffFileFilter: "",
      branchDiffScrollTop: 0,
      branchDiffStateByRepo: {},
    });
  });

  afterEach(() => useAppStore.setState(original, true));

  it("setRepoPath restores each repo's draft and applied comparison without leaking filters", () => {
    const repoA = "C:\\repos\\a";
    const repoB = "C:\\repos\\b";
    const store = useAppStore.getState();

    store.setRepoPath(repoA);
    store.setBranchDiffSource("main");
    store.setBranchDiffTarget("feature/a");
    store.setBranchDiffMergeBase(true);
    store.applyBranchDiff();
    store.setBranchDiffSelectedPath("a.ts");
    store.setBranchDiffFileFilter("only-a");
    store.setBranchDiffScrollTop(120);

    store.setRepoPath(repoB);
    expect(useAppStore.getState()).toMatchObject({
      branchDiffSource: null,
      branchDiffTarget: null,
      branchDiffApplied: null,
      branchDiffFileFilter: "",
      branchDiffScrollTop: 0,
    });

    store.setBranchDiffSource("release");
    store.setBranchDiffTarget("feature/b");
    store.setBranchDiffFileFilter("only-b");
    store.setRepoPath(repoA);

    expect(useAppStore.getState()).toMatchObject({
      branchDiffSource: "main",
      branchDiffTarget: "feature/a",
      branchDiffApplied: { source: "main", target: "feature/a", mergeBase: true },
      branchDiffSelectedPath: "a.ts",
      branchDiffFileFilter: "only-a",
      branchDiffScrollTop: 120,
    });
  });

  it("clears a closed active repo and restores the requested repo during tab restoration", () => {
    const repoA = "C:\\repos\\a";
    const repoB = "C:\\repos\\b";
    const store = useAppStore.getState();

    store.setRepoPath(repoA);
    store.setBranchDiffSource("main");
    store.setBranchDiffTarget("feature/a");
    store.setBranchDiffFileFilter("only-a");
    store.setRepoPath(repoB);
    store.setBranchDiffSource("release");
    store.setBranchDiffTarget("feature/b");
    store.setBranchDiffFileFilter("only-b");

    store.restoreRepoTabs([repoA, repoB], repoA);
    expect(useAppStore.getState()).toMatchObject({
      repoPath: repoA,
      branchDiffSource: "main",
      branchDiffTarget: "feature/a",
      branchDiffFileFilter: "only-a",
    });

    store.removeRepoTab(repoA);
    expect(useAppStore.getState()).toMatchObject({
      repoPath: null,
      branchDiffSource: null,
      branchDiffTarget: null,
      branchDiffApplied: null,
      branchDiffFileFilter: "",
      branchDiffStateByRepo: { [repoB]: expect.any(Object) },
    });
    expect(useAppStore.getState().branchDiffStateByRepo[repoA]).toBeUndefined();
  });
});
