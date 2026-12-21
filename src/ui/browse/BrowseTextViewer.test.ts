// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({
  fileContent: vi.fn(),
  surfaces: [] as Array<{
    showFile: ReturnType<typeof vi.fn>;
    mount: ReturnType<typeof vi.fn>;
    dispose: ReturnType<typeof vi.fn>;
    showEmpty: ReturnType<typeof vi.fn>;
    revealLine: ReturnType<typeof vi.fn>;
    getCursorLine: ReturnType<typeof vi.fn>;
    getSelection: ReturnType<typeof vi.fn>;
  }>,
}));

vi.mock("../../services", () => ({
  workspace: {
    fileContent: mock.fileContent,
    fileContentForceText: vi.fn(),
    fileSize: vi.fn(),
  },
}));

vi.mock("../../surfaces/MonacoDiffSurface", () => ({
  MonacoDiffSurface: class {
    showFile = vi.fn();
    mount = vi.fn();
    dispose = vi.fn();
    showEmpty = vi.fn();
    revealLine = vi.fn();
    getCursorLine = vi.fn(() => null);
    getSelection = vi.fn(() => null);

    constructor() {
      mock.surfaces.push(this);
    }
  },
}));

import { useAppStore } from "../../store/app";
import { BrowseTextViewer } from "./BrowseTextViewer";

let root: Root | null = null;
let host: HTMLDivElement;
let client: QueryClient;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  mock.fileContent.mockReset().mockResolvedValue({
    path: "docs/README.md",
    text: "# Hello\n\nSee [guide](guide.md) and [web](https://example.test).",
    encoding: "utf-8",
    isBinary: false,
    omitted: false,
  });
  mock.surfaces.length = 0;
  useAppStore.setState({
    repoPath: "C:\\work\\repo",
    diffLanguage: "",
    viewerFocusRequest: 0,
    pendingViewerLine: null,
  });
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    callback(0);
    return 1;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {});
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  client.clear();
  host.remove();
  useAppStore.setState({ pendingViewerLine: null, viewerFocusRequest: 0 });
  vi.unstubAllGlobals();
});

async function renderViewer() {
  await act(async () => root?.render(
    createElement(QueryClientProvider, { client }, createElement(BrowseTextViewer, { path: "docs/README.md" })),
  ));
  await act(async () => {
    await vi.waitFor(() => expect(mock.fileContent).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(host.querySelector("h1")).not.toBeNull());
  });
}

it("renders Markdown safely and preserves the source toggle for pending search hits", async () => {
  await renderViewer();

  expect(host.querySelector("h1")?.textContent).toBe("Hello");
  expect(host.querySelector("button")?.textContent).toBe("プレビュー");
  expect(host.querySelector("a")).toBeNull();
  expect(host.querySelector("button.link")?.textContent).toBe("guide");
  expect(host.textContent).toContain("web");

  const sourceToggle = [...host.querySelectorAll("button")]
    .find((button) => button.textContent === "ソース")!;
  await act(async () => sourceToggle.click());
  expect(host.querySelector('[data-workspace-entry="preferred"]')).not.toBeNull();
  expect(host.querySelector("h1")).toBeNull();

  const previewToggle = [...host.querySelectorAll("button")]
    .find((button) => button.textContent === "プレビュー")!;
  await act(async () => previewToggle.click());
  expect(host.querySelector("h1")?.textContent).toBe("Hello");

  await act(async () => useAppStore.setState({ pendingViewerLine: 7 }));
  const surface = mock.surfaces[0];
  expect(surface.revealLine).toHaveBeenCalledWith(7);
  expect(host.querySelector('[data-workspace-entry="preferred"]')).not.toBeNull();
  expect(host.querySelector("h1")).toBeNull();
});
