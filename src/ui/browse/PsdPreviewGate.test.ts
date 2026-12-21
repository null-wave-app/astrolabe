// @vitest-environment happy-dom
import { testWheelEvent } from "../common/testWheelEvent";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  fileSize: vi.fn(),
  filePsdBytes: vi.fn(),
  openPathWith: vi.fn(),
  parsePsdBuffer: vi.fn(),
  parsePsdComposite: vi.fn(),
  comparePsdMetadata: vi.fn(),
  isolatePsdLayer: vi.fn(() => new Map()),
}));

vi.mock("../../services", () => ({ workspace: mocks }));
vi.mock("./psdViewer", () => ({
  parsePsdBuffer: mocks.parsePsdBuffer,
  parsePsdComposite: mocks.parsePsdComposite,
  comparePsdMetadata: mocks.comparePsdMetadata,
}));
vi.mock("./PsdLayerPanel", () => ({
  PsdLayerPanel: ({ onToggleVisibility }: { onToggleVisibility: (id: string, hidden: boolean, initial: boolean) => void }) =>
    createElement("button", { onClick: () => onToggleVisibility("L1", true, false) }, "layers"),
  isolatePsdLayer: mocks.isolatePsdLayer,
  LayerThumbnail: () => null,
}));
vi.mock("../diff/MediaDiffView", () => ({
  MediaCompareBody: () => createElement("div", null, "media"),
}));

import type { ContentRef } from "../../domain/diff";
import { useAppStore } from "../../store/app";
import { gitBrowseFileSource } from "./browseFileSource";
import { BrowsePsdView } from "./BrowsePsdView";
import { PsdDiffView } from "../diff/PsdDiffView";

const LARGE_PSD_BYTES = 33 * 1024 * 1024;
const BOUNDARY_PSD_BYTES = 25 * 1024 * 1024;
const SMALL_PSD_BYTES = 2 * 1024 * 1024;
const REPO = "C:\\work\\repo";
const WORKDIR: ContentRef = { kind: "workdir" };

function documentFor(path: string) {
  return {
    width: 1,
    height: 1,
    bitsPerChannel: 8,
    colorMode: "RGB",
    layers: [],
    layerCount: 0,
    aggregateLayerPixels: 0,
    previewUrl: `data:image/png;base64,${path}`,
    compose: vi.fn(() => `data:image/png;base64,${path}`),
    getLayerThumbnail: vi.fn(() => null),
  };
}

function renderWithQueries(root: Root, client: QueryClient, child: ReactNode) {
  root.render(createElement(QueryClientProvider, { client }, child));
}

function embeddedViewerButton(host: HTMLElement) {
  return [...host.querySelectorAll<HTMLButtonElement>("button")]
    .find((button) => button.textContent?.includes("内蔵Viewerで開く"));
}

async function waitForEmbeddedViewer(host: HTMLElement) {
  await vi.waitFor(() => expect(embeddedViewerButton(host)).toBeTruthy());
}

let root: Root;
let host: HTMLDivElement;
let client: QueryClient;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  mocks.fileSize.mockReset().mockResolvedValue(LARGE_PSD_BYTES);
  mocks.filePsdBytes.mockReset().mockResolvedValue(new ArrayBuffer(8));
  mocks.openPathWith.mockReset().mockResolvedValue(undefined);
  mocks.parsePsdBuffer.mockReset().mockImplementation(async (buffer: ArrayBuffer) => documentFor(String(buffer.byteLength)));
  mocks.parsePsdComposite.mockReset().mockResolvedValue(documentFor("composite"));
  mocks.comparePsdMetadata.mockReset().mockReturnValue({
    changed: false,
    documentFields: [],
    layerChanges: [],
    allLayers: [],
  });
  // The product gate must keep its 25 MiB ceiling even if the general large-file
  // preference is raised above it.
  useAppStore.setState({ repoPath: REPO, largeFileSoftWarningThresholdMiB: 100 });
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  client.clear();
  host.remove();
});

it("does not read PSD bytes before approval and does not reuse approval for another same-size Browse file", async () => {
  await act(async () => renderWithQueries(root, client, createElement(BrowsePsdView, {
    repoPath: REPO,
    path: "parts.psd",
  })));
  await waitForEmbeddedViewer(host);
  expect(mocks.fileSize).toHaveBeenCalledWith("parts.psd", WORKDIR);
  expect(mocks.filePsdBytes).not.toHaveBeenCalled();
  expect(mocks.parsePsdBuffer).not.toHaveBeenCalled();

  await act(async () => embeddedViewerButton(host)!.click());
  await vi.waitFor(() => expect(mocks.parsePsdBuffer).toHaveBeenCalledTimes(1));
  expect(mocks.filePsdBytes).toHaveBeenCalledWith("parts.psd", WORKDIR);

  await act(async () => renderWithQueries(root, client, createElement(BrowsePsdView, {
    repoPath: REPO,
    path: "other.psd",
  })));
  await waitForEmbeddedViewer(host);
  expect(mocks.fileSize).toHaveBeenCalledWith("other.psd", WORKDIR);
  expect(mocks.parsePsdBuffer).toHaveBeenCalledTimes(1);
  expect(mocks.filePsdBytes).toHaveBeenCalledTimes(1);

  await act(async () => embeddedViewerButton(host)!.click());
  await vi.waitFor(() => expect(mocks.parsePsdBuffer).toHaveBeenCalledTimes(2));
  expect(mocks.filePsdBytes).toHaveBeenLastCalledWith("other.psd", WORKDIR);
});

it("gates a PSD at exactly 25 MiB even when the general large-file setting is higher", async () => {
  mocks.fileSize.mockResolvedValue(BOUNDARY_PSD_BYTES);
  await act(async () => renderWithQueries(root, client, createElement(BrowsePsdView, {
    repoPath: REPO,
    path: "boundary.psd",
  })));
  await waitForEmbeddedViewer(host);
  expect(mocks.fileSize).toHaveBeenCalledWith("boundary.psd", WORKDIR);
  expect(mocks.filePsdBytes).not.toHaveBeenCalled();
  expect(mocks.parsePsdBuffer).not.toHaveBeenCalled();

  await act(async () => embeddedViewerButton(host)!.click());
  await vi.waitFor(() => expect(mocks.parsePsdBuffer).toHaveBeenCalledTimes(1));
  expect(mocks.filePsdBytes).toHaveBeenCalledWith("boundary.psd", WORKDIR);
});

it("offers composite-only from the split menu without decoding PSD layers", async () => {
  await act(async () => renderWithQueries(root, client, createElement(BrowsePsdView, {
    repoPath: REPO,
    path: "composite.psd",
  })));
  await waitForEmbeddedViewer(host);
  expect(mocks.filePsdBytes).not.toHaveBeenCalled();

  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="開く方法を選択"]')!.click());
  const compositeAction = [...host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
    .find((button) => button.textContent === "合成画像のみ");
  expect(compositeAction).toBeTruthy();
  await act(async () => compositeAction!.click());
  await vi.waitFor(() => expect(mocks.parsePsdComposite).toHaveBeenCalledTimes(1));
  expect(mocks.parsePsdBuffer).not.toHaveBeenCalled();
});

it("opens the worktree file externally from the split menu without reading PSD bytes", async () => {
  await act(async () => renderWithQueries(root, client, createElement(BrowsePsdView, {
    repoPath: REPO,
    path: "external.psd",
  })));
  await waitForEmbeddedViewer(host);

  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="開く方法を選択"]')!.click());
  const defaultAction = [...host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
    .find((button) => button.textContent === "既定のアプリで開く");
  expect(defaultAction).toBeTruthy();
  await act(async () => defaultAction!.click());
  await vi.waitFor(() => expect(mocks.openPathWith).toHaveBeenCalledWith("C:\\work\\repo\\external.psd", null));
  expect(mocks.filePsdBytes).not.toHaveBeenCalled();
});

it("keeps a missing original side byte-free until approval, then reads only the worktree PSD", async () => {
  const target = {
    path: "parts.psd",
    originalPath: "parts.psd",
    modifiedPath: "parts.psd",
    originalRef: null,
    modifiedRef: WORKDIR,
  };
  await act(async () => renderWithQueries(root, client, createElement(PsdDiffView, { target })));
  await waitForEmbeddedViewer(host);
  expect(mocks.filePsdBytes).not.toHaveBeenCalled();
  expect(mocks.parsePsdBuffer).not.toHaveBeenCalled();

  await act(async () => embeddedViewerButton(host)!.click());
  await vi.waitFor(() => expect(mocks.parsePsdBuffer).toHaveBeenCalledTimes(1));
  expect(mocks.filePsdBytes).toHaveBeenCalledTimes(1);
  expect(mocks.filePsdBytes).toHaveBeenCalledWith("parts.psd", WORKDIR);
  expect(mocks.parsePsdBuffer).toHaveBeenCalledTimes(1);
});

it("preflights both diff sides and reads the small side together with the approved large side", async () => {
  mocks.fileSize.mockImplementation(async (path: string) =>
    path === "small.psd" ? SMALL_PSD_BYTES : LARGE_PSD_BYTES,
  );
  const target = {
    path: "large.psd",
    originalPath: "small.psd",
    modifiedPath: "large.psd",
    originalRef: { kind: "index" as const },
    modifiedRef: WORKDIR,
  };
  await act(async () => renderWithQueries(root, client, createElement(PsdDiffView, { target })));
  await waitForEmbeddedViewer(host);
  expect(mocks.fileSize).toHaveBeenCalledWith("small.psd", target.originalRef);
  expect(mocks.fileSize).toHaveBeenCalledWith("large.psd", target.modifiedRef);
  expect(mocks.filePsdBytes).not.toHaveBeenCalled();
  expect(mocks.parsePsdBuffer).not.toHaveBeenCalled();

  await act(async () => embeddedViewerButton(host)!.click());
  await vi.waitFor(() => expect(mocks.parsePsdBuffer).toHaveBeenCalledTimes(2));
  expect(mocks.filePsdBytes).toHaveBeenCalledWith("small.psd", target.originalRef);
  expect(mocks.filePsdBytes).toHaveBeenCalledWith("large.psd", target.modifiedRef);
});

it("automatically reads a PSD just below 25 MiB", async () => {
  mocks.fileSize.mockResolvedValue(25 * 1024 * 1024 - 1);
  await act(async () => renderWithQueries(root, client, createElement(BrowsePsdView, {
    repoPath: REPO,
    path: "small.psd",
  })));
  await vi.waitFor(() => expect(mocks.parsePsdBuffer).toHaveBeenCalledTimes(1));
  expect(mocks.filePsdBytes).toHaveBeenCalledWith("small.psd", WORKDIR);
  expect(embeddedViewerButton(host)).toBeUndefined();
});

it("requires a new approval when returning to a previously opened large PSD", async () => {
  const select = async (path: string) => {
    await act(async () => renderWithQueries(root, client, createElement(BrowsePsdView, { repoPath: REPO, path })));
    await waitForEmbeddedViewer(host);
  };
  await select("parts.psd");
  await act(async () => embeddedViewerButton(host)!.click());
  await vi.waitFor(() => expect(mocks.filePsdBytes).toHaveBeenCalledTimes(1));

  await select("other.psd");
  await select("parts.psd");
  expect(mocks.filePsdBytes).toHaveBeenCalledTimes(1);
  expect(embeddedViewerButton(host)).toBeDefined();
});

it("requires fresh approval for the same PSD from a different source", async () => {
  const renderSource = async (cacheKey: string) => {
    const fileSource = { ...gitBrowseFileSource, cacheKey };
    await act(async () => renderWithQueries(root, client, createElement(BrowsePsdView, {
      repoPath: REPO, path: "parts.psd", fileSource,
    })));
    await waitForEmbeddedViewer(host);
  };
  await renderSource("folder:a");
  await act(async () => embeddedViewerButton(host)!.click());
  await vi.waitFor(() => expect(mocks.filePsdBytes).toHaveBeenCalledTimes(1));
  await renderSource("folder:b");
  expect(mocks.filePsdBytes).toHaveBeenCalledTimes(1);
  expect(mocks.parsePsdBuffer).toHaveBeenCalledTimes(1);
});

it("keeps the browse viewport when a layer is hidden and resets only the view on demand", async () => {
  mocks.fileSize.mockResolvedValue(SMALL_PSD_BYTES);
  const doc = documentFor("start");
  doc.compose.mockReturnValue("data:image/png;base64,updated");
  mocks.parsePsdBuffer.mockResolvedValue(doc);
  await act(async () => renderWithQueries(root, client, createElement(BrowsePsdView, {
    repoPath: REPO, path: "layers.psd",
  })));
  const image = () => host.querySelector("img")!;
  const button = (name: string) => [...host.querySelectorAll("button")].find(b => b.textContent === name)!;
  await vi.waitFor(() => expect(image()).toBeTruthy());
  const initial = image().style.transform;
  await act(async () => {
    image().dispatchEvent(testWheelEvent(-120, 24));
  });
  const transformed = image().style.transform;
  expect(transformed).not.toBe(initial);
  expect(transformed).not.toContain("NaN");
  expect(transformed).not.toContain("translate3d(0px, 0px");
  await act(async () => button("layers").click());
  expect(image().src).toContain("updated");
  expect(image().style.transform).toBe(transformed);
  await act(async () => button("初期位置に戻す").click());
  expect(image().style.transform).toBe(initial);
  expect(image().src).toContain("updated");
});
