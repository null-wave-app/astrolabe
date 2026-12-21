import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  NO_EXTENSION_OPEN_WITH_APP_KEY,
  addOpenWithApp,
  getOpenWithAppExtensionKey,
  getOpenWithAppForFile,
  getOpenWithApps,
  removeOpenWithApp,
  setOpenWithAppForFile,
} from "./openWithApps";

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

describe("openWithApps", () => {
  beforeEach(() => vi.stubGlobal("localStorage", makeStorage()));
  afterEach(() => vi.unstubAllGlobals());

  it("keeps the existing registered-app list format", () => {
    localStorage.setItem("gitgui.openWithApps", '[{"name":"Viewer","path":"C:/viewer.exe"}]');
    expect(getOpenWithApps()).toEqual([{ name: "Viewer", path: "C:/viewer.exe" }]);
  });

  it("normalizes extension keys and has a stable extensionless key", () => {
    expect(getOpenWithAppExtensionKey("folder/REPORT.PDF")).toBe("pdf");
    expect(getOpenWithAppExtensionKey("folder\\report.Pdf")).toBe("pdf");
    expect(getOpenWithAppExtensionKey("LICENSE")).toBe(NO_EXTENSION_OPEN_WITH_APP_KEY);
    expect(getOpenWithAppExtensionKey(".env")).toBe(NO_EXTENSION_OPEN_WITH_APP_KEY);
  });

  it("associates a registered viewer with a file extension", () => {
    addOpenWithApp("Image Viewer", "C:/viewer.exe");
    expect(setOpenWithAppForFile("images/photo.PNG", "C:/viewer.exe")).toEqual({
      name: "Image Viewer",
      path: "C:/viewer.exe",
    });
    expect(getOpenWithAppForFile("other/icon.png")).toEqual({
      name: "Image Viewer",
      path: "C:/viewer.exe",
    });
  });

  it("associates extensionless files with their dedicated key", () => {
    addOpenWithApp("Text Viewer", "C:/text.exe");
    setOpenWithAppForFile("README", "C:/text.exe");
    expect(getOpenWithAppForFile("LICENSE")).toEqual({ name: "Text Viewer", path: "C:/text.exe" });
  });

  it("does not save associations to an unregistered app", () => {
    expect(setOpenWithAppForFile("report.pdf", "C:/missing.exe")).toBeNull();
    expect(getOpenWithAppForFile("report.pdf")).toBeNull();
  });

  it("ignores and clears associations when their registered app is removed", () => {
    addOpenWithApp("PDF Viewer", "C:/pdf.exe");
    setOpenWithAppForFile("report.pdf", "C:/pdf.exe");
    removeOpenWithApp("C:/pdf.exe");
    expect(getOpenWithAppForFile("another.pdf")).toBeNull();
  });

  it("ignores a stored association whose app is no longer registered", () => {
    localStorage.setItem("gitgui.openWithAppByExtension", '{"pdf":"C:/removed.exe"}');
    expect(getOpenWithAppForFile("report.pdf")).toBeNull();
  });
});
