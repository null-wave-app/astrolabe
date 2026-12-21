// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

const { openPathWith } = vi.hoisted(() => ({ openPathWith: vi.fn() }));
vi.mock("../../services", () => ({ workspace: { openPathWith } }));
vi.mock("@tanstack/react-query", () => ({
  useQueries: () => [{ data: 1024, isFetchedAfterMount: true }],
  useQuery: ({ queryKey }: { queryKey: string[] }) =>
    queryKey[0] === "psdDocument" ? { isError: true, error: new Error("PSD decode failed") } : {},
}));
vi.mock("./BrowseTextViewer", () => ({ BrowseTextViewer: () => null }));
vi.mock("./BrowseMediaView", () => ({ BrowseMediaView: () => null }));
vi.mock("./BrowseSpreadsheetView", () => ({ BrowseSpreadsheetView: () => null }));
import { addOpenWithApp, setOpenWithAppForFile } from "../../lib/openWithApps";
import { useAppStore } from "../../store/app";
import { BrowseViewer } from "./BrowseViewer";

it("keeps external PSD actions visible during preview errors and reflects settings immediately", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const repoPath = "E:\\tmp\\sample-repo";
  const psdPath = `${repoPath}\\parts.psd`;
  const exe = "C:\\Program Files\\Viewer.exe";
  openPathWith.mockReset().mockRejectedValueOnce(new Error("登録された既定アプリがありません"))
    .mockResolvedValue(undefined);
  useAppStore.setState({ repoPath });
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(BrowseViewer, { path: "parts.psd" })));
    expect(host.textContent).toContain("PSD decode failed");
    const findButton = (label: string) => [...host.querySelectorAll("button")].find((item) => item.textContent === label)!;
    await act(async () => findButton("既定のアプリで開く").click());
    expect(openPathWith).toHaveBeenCalledWith(psdPath, null);
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("登録された既定アプリがありません");

    await act(async () => {
      addOpenWithApp("PSD Viewer", exe);
      setOpenWithAppForFile("parts.psd", exe);
    });
    await act(async () => findButton("PSD Viewerで開く").click());
    expect(openPathWith).toHaveBeenLastCalledWith(psdPath, exe);
    expect(host.querySelector('[role="alert"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    localStorage.removeItem("gitgui.openWithApps");
    localStorage.removeItem("gitgui.openWithAppByExtension");
  }
});
