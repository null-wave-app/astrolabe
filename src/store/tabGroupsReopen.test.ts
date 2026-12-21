import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useAppStore } from "./app";

const original = useAppStore.getState();
beforeEach(() => {
  vi.stubGlobal("navigator", { platform: "Win32" });
  useAppStore.setState({
    repoPath: null,
    repoTabs: ["C:\\Work\\grouped", "C:\\Work\\other"],
    tabGroups: [{ id: "G", name: "Group", collapsed: false, colorIndex: 0 }],
    tabGroupAssignments: { "C:\\Work\\grouped": "G", "C:\\WORK\\reopen": "G" },
  });
});
afterEach(() => {
  useAppStore.setState(original, true);
  vi.unstubAllGlobals();
});

it("reopens a previously grouped repo next to its group and canonicalizes its path", () => {
  useAppStore.getState().setRepoPath("c:/work/reopen");
  expect(useAppStore.getState().repoTabs).toEqual([
    "C:\\Work\\grouped", "c:/work/reopen", "C:\\Work\\other",
  ]);
  expect(useAppStore.getState().tabGroupAssignments).toEqual({
    "C:\\Work\\grouped": "G", "c:/work/reopen": "G",
  });
});

it("restores grouped tabs together and retains the matching active tab spelling", () => {
  useAppStore.getState().restoreRepoTabs(
    ["C:\\Work\\grouped", "C:\\Work\\other", "c:/work/reopen"],
    "C:\\WORK\\REOPEN",
  );
  expect(useAppStore.getState().repoTabs).toEqual([
    "C:\\Work\\grouped", "c:/work/reopen", "C:\\Work\\other",
  ]);
  expect(useAppStore.getState().repoPath).toBe("c:/work/reopen");
});
