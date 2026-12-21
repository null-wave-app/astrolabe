// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({
  listDir: vi.fn(),
  listFiles: vi.fn(),
  scrollIntoView: vi.fn(),
  rafs: [] as Array<FrameRequestCallback | null>,
}));

vi.mock("../../services", () => ({
  workspace: {
    browseListDir: mock.listDir,
    browseListFiles: mock.listFiles,
    listFiles: mock.listFiles,
    openPathWith: vi.fn().mockResolvedValue(undefined),
  },
}));
vi.mock("../hooks/useGitError", () => ({ useGitErrorHandler: () => vi.fn() }));
vi.mock("../common/openWithActions", () => ({
  openWithMenuItems: () => [],
  registerOpenWithApp: vi.fn().mockResolvedValue(null),
}));
vi.mock("../common/ContextMenu", () => ({
  useContextMenu: () => ({ isOpen: false, open: vi.fn(), element: null }),
}));
vi.mock("@tauri-apps/plugin-opener", () => ({ revealItemInDir: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@tanstack/react-query", () => ({
  useQuery: ({ queryKey }: { queryKey: readonly unknown[] }) => ({
    data: queryKey[0] === "browseListDir"
      ? [{ name: "one.txt", isDir: false }, { name: "two.txt", isDir: false }]
      : [],
    isLoading: false,
    isError: false,
  }),
}));

import { useAppStore } from "../../store/app";
import { BrowseExplorer } from "./BrowseExplorer";

let root: Root | null = null;
let host: HTMLDivElement;

async function render() {
  await act(async () => root?.render(createElement(BrowseExplorer)));
}

async function flushAnimationFrames() {
  const pending = mock.rafs.splice(0);
  await act(async () => {
    pending.forEach((callback) => callback?.(0));
  });
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  mock.listDir.mockReset();
  mock.listFiles.mockReset();
  mock.scrollIntoView.mockReset();
  mock.rafs.length = 0;
  useAppStore.setState({
    repoPath: "C:\\work\\repo",
    browseSelectedPath: "one.txt",
    browseRevealRequest: 0,
    browseTreeSelf: new Map(),
    browseTreeCascade: new Map(),
    browseInclude: "",
    browseExclude: "",
  });
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    mock.rafs.push(callback);
    return mock.rafs.length;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    if (id > 0) mock.rafs[id - 1] = null;
  });
  vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(function (this: HTMLElement) {
    mock.scrollIntoView(this);
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  useAppStore.setState({ browseRevealRequest: 0, browseSelectedPath: null, browseTreeSelf: new Map() });
});

it("scrolls only for an explicit reveal, not for a later ordinary file click", async () => {
  await render();
  const one = host.querySelector<HTMLButtonElement>('[data-browse-file="one.txt"]')!;
  const two = host.querySelector<HTMLButtonElement>('[data-browse-file="two.txt"]')!;
  expect(one).toBeDefined();
  expect(two).toBeDefined();

  await act(async () => useAppStore.getState().revealBrowseFile());
  await flushAnimationFrames();
  expect(mock.scrollIntoView).toHaveBeenCalledTimes(1);

  mock.scrollIntoView.mockClear();
  await act(async () => two.click());
  await flushAnimationFrames();
  expect(useAppStore.getState().browseSelectedPath).toBe("two.txt");
  expect(mock.scrollIntoView).not.toHaveBeenCalled();
});
