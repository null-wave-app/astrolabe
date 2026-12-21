// @vitest-environment happy-dom
import { act, createElement, type ReactNode, type KeyboardEventHandler } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

vi.mock("../../store/app", () => ({
  useAppStore: (selector: (state: Record<string, unknown>) => unknown) => selector({
    repoPath: "C:\\work\\repo",
    browseSelectedPath: "image.png",
    browseInclude: "",
    browseExclude: "",
    expandAllBrowseDirs: () => {},
    collapseAllBrowseDirs: () => {},
    revealBrowseFile: () => {},
    setBrowseInclude: () => {},
    setBrowseExclude: () => {},
  }),
}));
vi.mock("react-resizable-panels", () => ({
  Group: ({ children }: { children: ReactNode }) => createElement("div", null, children),
  Panel: ({ children, onKeyDown }: { children: ReactNode; onKeyDown?: KeyboardEventHandler<HTMLDivElement> }) =>
    createElement("div", { onKeyDown }, children),
  Separator: () => null,
  useDefaultLayout: () => ({}),
  usePanelRef: () => ({ current: null }),
}));
vi.mock("../common/GitOpsToolbar", () => ({
  GitOpsToolbar: () => createElement("nav", { "data-testid": "git-ops" }, "Fetch Pull Push ＋ ブランチ"),
}));
vi.mock("../common/TreeExpandButtons", () => ({ TreeExpandButtons: () => null }));
vi.mock("./BrowseExplorer", () => ({ BrowseExplorer: () => createElement("div", { "data-workspace-scope": "explorer", tabIndex: -1 }, "Explorer") }));
vi.mock("./BrowseViewer", () => ({ BrowseViewer: () => createElement("div", null, "Viewer") }));
vi.mock("../terminal/ExplorerTerminalPanel", () => ({
  ExplorerTerminalPanel: () => createElement("div", { "data-testid": "persistent-terminal" }),
}));
import { BrowseView } from "./BrowseView";

it("mounts the shared Git operation toolbar above the Explorer and Viewer", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () => root.render(createElement(BrowseView)));
    const toolbar = container.querySelector('[data-testid="git-ops"]');
    expect(toolbar).not.toBeNull();
    expect(container.querySelectorAll('[data-testid="git-ops"]')).toHaveLength(1);
    expect(container.firstElementChild?.firstElementChild).toBe(toolbar);
    expect(container.textContent).toContain("Explorer");
    expect(container.textContent).toContain("Viewer");
  } finally {
    await act(async () => root.unmount());
  }
});

it("hides old Explorer and Viewer data during repo loading without unmounting terminal sessions", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () => root.render(createElement(BrowseView, { active: true, busy: false })));
    const terminal = container.querySelector('[data-testid="persistent-terminal"]');
    expect(container.textContent).toContain("Explorer");
    expect(container.textContent).toContain("Viewer");
    await act(async () => root.render(createElement(BrowseView, { active: true, busy: true })));
    expect(container.textContent).not.toContain("Explorer");
    expect(container.textContent).not.toContain("Viewer");
    expect(container.textContent).toContain("リポジトリを切り替えています");
    expect(container.querySelector('[data-testid="persistent-terminal"]')).toBe(terminal);
  } finally {
    await act(async () => root.unmount());
  }
});


it("moves Ctrl+F from the Explorer tree to the path filter", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(createElement(BrowseView)));
    const tree = container.querySelector<HTMLElement>('[data-workspace-scope="explorer"]')!;
    const filter = container.querySelector<HTMLInputElement>('[aria-keyshortcuts="Control+F"]')!;
    tree.focus();
    const key = new KeyboardEvent("keydown", { key: "f", ctrlKey: true, bubbles: true, cancelable: true });
    await act(async () => { tree.dispatchEvent(key); });
    expect(key.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(filter);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
