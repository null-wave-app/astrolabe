import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { exportSettings, importSettings } from "./settingsIo";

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

describe("settingsIo", () => {
  beforeEach(() => {
    vi.stubGlobal("localStorage", makeStorage());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("round-trips: export then import into a fresh store restores the same keys", () => {
    localStorage.setItem("gitgui.terminalShell", "bash");
    localStorage.setItem("gitgui.diffContentMode", "full");
    const exported = exportSettings();

    // 別のストレージ（初期状態）に復元する。
    vi.stubGlobal("localStorage", makeStorage());
    const result = importSettings(exported);

    expect(result.error).toBeUndefined();
    expect(result.applied).toBe(2);
    expect(localStorage.getItem("gitgui.terminalShell")).toBe("bash");
    expect(localStorage.getItem("gitgui.diffContentMode")).toBe("full");
  });

  it("exportSettings ignores non-gitgui. keys", () => {
    localStorage.setItem("gitgui.uiScale", "1");
    localStorage.setItem("someOtherApp.token", "secret");
    const exported = JSON.parse(exportSettings());
    expect(exported.exportedKeys).toEqual({ "gitgui.uiScale": "1" });
  });

  it("only includes workspace data for an explicit local backup", () => {
    const local = ["recentRepos", "commitDraftByRepo", "hostMappings", "repoTabs",
      "openWithApps", "tabGroups", "languagePack.demo", "futureKey"];
    for (const name of local) localStorage.setItem("gitgui." + name, "private value");
    localStorage.setItem("gitgui.terminalFontSize", "18");
    localStorage.setItem("react-resizable-panels:gitgui.layout.main.v2", "{}");
    localStorage.setItem("otherApp.key", "unrelated");
    const normal = exportSettings();
    const full = exportSettings(true);
    expect(normal).not.toContain("private value");
    expect(full).not.toContain("unrelated");
    expect(exportSettings()).toBe(normal);
    localStorage.clear();
    expect(importSettings(normal).applied).toBe(2);
    expect(importSettings(full).applied).toBe(local.length + 2);
    for (const name of local) expect(localStorage.getItem("gitgui." + name)).toBe("private value");
  });

  it("filters workspace keys inserted into a preferences export and accepts old backups", () => {
    const old = { version: 1, exportedKeys: { "gitgui.recentRepos": "local" } };
    expect(importSettings(JSON.stringify({ ...old, scope: "preferences" })).applied).toBe(0);
    expect(importSettings(JSON.stringify(old)).applied).toBe(1);
  });

  it("returns an error for malformed JSON and applies nothing", () => {
    localStorage.setItem("gitgui.uiScale", "1");
    const result = importSettings("{ not valid json ");
    expect(result.applied).toBe(0);
    expect(result.error).toBeTruthy();
    // 既存の設定は変更されていない
    expect(localStorage.getItem("gitgui.uiScale")).toBe("1");
  });

  it("returns an error for valid JSON that isn't the expected shape", () => {
    const result = importSettings(JSON.stringify({ foo: "bar" }));
    expect(result.applied).toBe(0);
    expect(result.error).toBeTruthy();
  });

  it("ignores non-gitgui. keys embedded in the imported payload", () => {
    const payload = JSON.stringify({
      version: 1,
      exportedKeys: {
        "gitgui.uiScale": "1.25",
        "evil.key": "should-not-be-written",
      },
    });
    const result = importSettings(payload);
    expect(result.applied).toBe(1);
    expect(localStorage.getItem("gitgui.uiScale")).toBe("1.25");
    expect(localStorage.getItem("evil.key")).toBeNull();
  });
});
