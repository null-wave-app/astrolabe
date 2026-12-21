// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({
  fileContent: vi.fn(),
  writeFile: vi.fn(),
  surfaces: [] as Array<{
    showDiff: ReturnType<typeof vi.fn>;
    mount: ReturnType<typeof vi.fn>;
    dispose: ReturnType<typeof vi.fn>;
    focus: ReturnType<typeof vi.fn>;
    setSelection: ReturnType<typeof vi.fn>;
    setSideBySide: ReturnType<typeof vi.fn>;
    setConflictHighlight: ReturnType<typeof vi.fn>;
    getModifiedValue: ReturnType<typeof vi.fn>;
    modifiedChange: ((text: string) => void) | null;
  }>,
}));

vi.mock("../../services", () => ({
  workspace: {
    fileContent: mock.fileContent,
    writeFile: mock.writeFile,
  },
}));

vi.mock("../hooks/useGitError", () => ({
  useGitErrorHandler: () => vi.fn(),
}));

vi.mock("../../surfaces/MonacoDiffSurface", () => ({
  MonacoDiffSurface: class {
    showDiff = vi.fn();
    private input = document.createElement("textarea");
    mount = vi.fn((element: HTMLElement) => element.append(this.input));
    dispose = vi.fn();
    focus = vi.fn(() => this.input.focus());
    setSelection = vi.fn();
    setSideBySide = vi.fn();
    setConflictHighlight = vi.fn();
    getModifiedValue = vi.fn(() => "edited from Monaco");
    modifiedChange: ((text: string) => void) | null = null;

    constructor() {
      mock.surfaces.push(this);
    }

    onModifiedChange(callback: (text: string) => void) {
      this.modifiedChange = callback;
    }
  },
}));

import { useAppStore } from "../../store/app";
import { EditFileModal } from "./EditFileModal";

let root: Root | null = null;
let host: HTMLDivElement;
let client: QueryClient;

const selection = {
  selectionStartLineNumber: 2,
  selectionStartColumn: 3,
  positionLineNumber: 2,
  positionColumn: 9,
};

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  mock.fileContent.mockReset().mockImplementation(async (path: string, ref: { kind: string }) => ({
    path,
    text: ref.kind === "index" ? "base" : "worktree",
    encoding: "utf-8",
    isBinary: false,
    omitted: false,
  }));
  mock.writeFile.mockReset().mockResolvedValue(undefined);
  mock.surfaces.length = 0;
  useAppStore.setState({ repoPath: "C:\\work\\repo", branchSwitching: false });
  useAppStore.getState().openEditFile("src/example.txt", selection);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    callback(0);
    return 1;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {});
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  client.clear();
  useAppStore.getState().closeEditFile();
  host.remove();
  vi.unstubAllGlobals();
});

it("focuses the modified editor at the requested selection and saves with Ctrl+S without closing", async () => {
  await act(async () => root?.render(createElement(QueryClientProvider, { client }, createElement(EditFileModal))));
  await act(async () => {
    await vi.waitFor(() => expect(mock.fileContent).toHaveBeenCalledTimes(2));
  });
  const surface = mock.surfaces[0];
  expect(surface).toBeDefined();
  expect(surface.showDiff).toHaveBeenCalledWith(
    expect.objectContaining({ text: "base" }),
    expect.objectContaining({ text: "worktree" }),
    expect.objectContaining({ editableModified: true }),
  );
  expect(surface.setSelection).toHaveBeenCalledWith(selection);
  expect(surface.focus).toHaveBeenCalled();

  const input = host.querySelector("textarea")!;
  expect(document.activeElement).toBe(input);
  await act(async () => {
    const save = new KeyboardEvent("keydown", { key: "s", ctrlKey: true, bubbles: true, cancelable: true });
    expect(input.dispatchEvent(save)).toBe(false);
    await vi.waitFor(() => expect(mock.fileContent.mock.calls.length).toBeGreaterThan(2));
  });
  expect(host.textContent).toContain("保存しました");

  expect(mock.writeFile).toHaveBeenCalledWith("src/example.txt", "edited from Monaco");
  expect(host.querySelector('[role="dialog"]')).not.toBeNull();
  expect(useAppStore.getState().editFileOpen).toBe(true);
  expect(surface.showDiff).toHaveBeenCalledTimes(1);
});
