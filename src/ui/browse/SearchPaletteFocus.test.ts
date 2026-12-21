// @vitest-environment happy-dom
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({ open: false }));
vi.mock("../../store/app", () => ({
  useAppStore: (selector: (state: Record<string, unknown>) => unknown) => selector({
    repoPath: "C:\\work\\search-test",
    quickOpenOpen: mock.open,
    searchInFilesOpen: mock.open,
    setQuickOpenOpen: () => {},
    setSearchInFilesOpen: () => {},
    selectBrowseFile: () => {},
    requestViewerFocus: () => {},
    openSearchHit: () => {},
  }),
}));
vi.mock("../../services", () => ({ workspace: {} }));
vi.mock("@tanstack/react-query", () => ({ useQuery: () => ({ data: undefined, isLoading: false }) }));
vi.mock("react-resizable-panels", () => ({
  Group: ({ children }: { children: ReactNode }) => createElement("div", null, children),
  Panel: ({ children }: { children: ReactNode }) => createElement("div", null, children),
  Separator: () => null,
  useDefaultLayout: () => ({}),
}));
vi.mock("./FilePreviewPane", () => ({ FilePreviewPane: () => null }));
import { QuickOpenPalette } from "./QuickOpenPalette";
import { SearchInFilesPalette } from "./SearchInFilesPalette";

let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  vi.useFakeTimers();
  mock.open = false;
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  localStorage.setItem("astrolabe.quickOpenFilters.v2:C:\\work\\search-test", JSON.stringify({
    query: "previous-file", include: "src", exclude: ".meta", regex: false,
  }));
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it.each([QuickOpenPalette, SearchInFilesPalette])("selects the main search input every time the palette opens (%#)", async (Palette) => {
  const select = vi.spyOn(HTMLInputElement.prototype, "select");
  async function render(open: boolean) {
    mock.open = open;
    await act(async () => root.render(createElement(Palette)));
    await act(async () => vi.advanceTimersByTime(0));
  }
  await render(false);
  await render(true);
  const first = container.querySelector<HTMLInputElement>('input:not([type="checkbox"])')!;
  expect(document.activeElement).toBe(first);
  expect(select.mock.contexts).toContain(first);
  expect(first.selectionStart).toBe(0);
  expect(first.selectionEnd).toBe(first.value.length);
  if (Palette === QuickOpenPalette) expect(first.value).toBe("previous-file");
  const calls = select.mock.calls.length;
  await render(false);
  await render(true);
  expect(select.mock.calls.length).toBe(calls + 1);
  const reopened = container.querySelector<HTMLInputElement>('input:not([type="checkbox"])')!;
  expect(document.activeElement).toBe(reopened);
  expect(reopened.selectionEnd).toBe(reopened.value.length);
});
