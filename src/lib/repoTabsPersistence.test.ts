import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  getRestoreTabsOnStartup,
  getSavedRepoTabs,
  hasSavedRepoTabs,
  saveRepoTabs,
  setRestoreTabsOnStartup,
  withActiveTab,
} from "./repoTabsPersistence";

/** Map ベースの最小 localStorage スタブ（vitest の node 環境には localStorage が無い）。 */
function makeStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    key: (i: number) => Array.from(map.keys())[i] ?? null,
    removeItem: (k: string) => map.delete(k),
    setItem: (k: string, v: string) => void map.set(k, String(v)),
  };
}

describe("repoTabsPersistence", () => {
  beforeEach(() => {
    vi.stubGlobal("localStorage", makeStorage());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("round-trips saved tabs and active path", () => {
    saveRepoTabs(["/a", "/b", "/c"], "/b");
    expect(getSavedRepoTabs()).toEqual({ paths: ["/a", "/b", "/c"], activePath: "/b" });
  });

  it("drops an active path that is not among the saved tabs", () => {
    saveRepoTabs(["/a", "/b"], "/gone");
    expect(getSavedRepoTabs().activePath).toBeNull();
  });

  it("restores the stored tab spelling for a Windows path with different separators and case", () => {
    vi.stubGlobal("navigator", { platform: "Win32" });
    saveRepoTabs(["C:\\Work\\Repo", "C:\\Work\\Other"], "c:/work/repo");
    expect(getSavedRepoTabs().activePath).toBe("C:\\Work\\Repo");
  });

  it("leaves the active untouched when activePath is omitted", () => {
    saveRepoTabs(["/a", "/b"], "/a");
    saveRepoTabs(["/a", "/b", "/c"]); // no active arg
    expect(getSavedRepoTabs().activePath).toBe("/a");
  });

  it("clears the active path when null is passed", () => {
    saveRepoTabs(["/a"], "/a");
    saveRepoTabs([], null);
    expect(getSavedRepoTabs()).toEqual({ paths: [], activePath: null });
  });

  it("distinguishes an explicitly saved empty tab list from first launch", () => {
    expect(hasSavedRepoTabs()).toBe(false);
    saveRepoTabs([], null);
    expect(hasSavedRepoTabs()).toBe(true);
  });

  it("returns empty and never throws on corrupt data", () => {
    localStorage.setItem("gitgui.repoTabs", "{not json");
    expect(getSavedRepoTabs()).toEqual({ paths: [], activePath: null });
  });

  it("defaults the restore flag to true and persists changes", () => {
    expect(getRestoreTabsOnStartup()).toBe(true);
    expect(setRestoreTabsOnStartup(false)).toBe(false);
    expect(getRestoreTabsOnStartup()).toBe(false);
    setRestoreTabsOnStartup(true);
    expect(getRestoreTabsOnStartup()).toBe(true);
  });

  it("does not throw when localStorage is unavailable", () => {
    vi.unstubAllGlobals(); // remove the stub → localStorage becomes undefined again
    expect(() => saveRepoTabs(["/a"], "/a")).not.toThrow();
    expect(getSavedRepoTabs()).toEqual({ paths: [], activePath: null });
    expect(getRestoreTabsOnStartup()).toBe(true);
  });
});

describe("withActiveTab", () => {
  it("appends active when not already present", () => {
    expect(withActiveTab(["/a", "/b"], "/c")).toEqual(["/a", "/b", "/c"]);
  });
  it("does not duplicate active already in the list", () => {
    expect(withActiveTab(["/a", "/b"], "/a")).toEqual(["/a", "/b"]);
  });
  it("keeps the list unchanged when active is null", () => {
    expect(withActiveTab(["/a", "/b"], null)).toEqual(["/a", "/b"]);
  });
  it("returns just the active when the saved list is empty", () => {
    expect(withActiveTab([], "/a")).toEqual(["/a"]);
    expect(withActiveTab([], null)).toEqual([]);
  });
  it("drops non-string entries defensively", () => {
    expect(withActiveTab(["/a", undefined as unknown as string, "/b"], "/a")).toEqual(["/a", "/b"]);
  });
});
