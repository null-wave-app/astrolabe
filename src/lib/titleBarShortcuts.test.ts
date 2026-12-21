import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  DEFAULT_TITLE_BAR_SHORTCUTS,
  getStoredTitleBarShortcuts,
  persistTitleBarShortcuts,
  setTitleBarShortcut,
} from "./titleBarShortcuts";

function makeStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key: string) => map.get(key) ?? null,
    key: (index: number) => Array.from(map.keys())[index] ?? null,
    removeItem: (key: string) => map.delete(key),
    setItem: (key: string, value: string) => void map.set(key, String(value)),
  };
}

describe("titleBarShortcuts", () => {
  beforeEach(() => vi.stubGlobal("localStorage", makeStorage()));
  afterEach(() => vi.unstubAllGlobals());

  it("defaults every title-bar action to off", () => {
    expect(getStoredTitleBarShortcuts()).toEqual(DEFAULT_TITLE_BAR_SHORTCUTS);
  });

  it("persists individual toggles without losing the others", () => {
    expect(setTitleBarShortcut("terminal", true)).toEqual({
      ...DEFAULT_TITLE_BAR_SHORTCUTS,
      terminal: true,
    });
    expect(setTitleBarShortcut("fileSearch", true)).toEqual({
      ...DEFAULT_TITLE_BAR_SHORTCUTS,
      terminal: true,
      fileSearch: true,
    });
    expect(getStoredTitleBarShortcuts()).toEqual({
      ...DEFAULT_TITLE_BAR_SHORTCUTS,
      terminal: true,
      fileSearch: true,
    });
  });

  it("sanitizes malformed stored JSON and unknown values", () => {
    localStorage.setItem("gitgui.titleBarShortcuts", '{"terminal":"yes","branchDiff":true');
    expect(getStoredTitleBarShortcuts()).toEqual(DEFAULT_TITLE_BAR_SHORTCUTS);
    localStorage.setItem(
      "gitgui.titleBarShortcuts",
      JSON.stringify({ terminal: 1, branchDiff: true, fileSearch: false }),
    );
    expect(getStoredTitleBarShortcuts()).toEqual({
      ...DEFAULT_TITLE_BAR_SHORTCUTS,
      branchDiff: true,
    });
  });

  it("does not throw when localStorage is unavailable", () => {
    vi.unstubAllGlobals();
    expect(() => persistTitleBarShortcuts({ terminal: true })).not.toThrow();
    expect(getStoredTitleBarShortcuts()).toEqual(DEFAULT_TITLE_BAR_SHORTCUTS);
  });
});
