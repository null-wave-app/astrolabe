// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mockStore = vi.hoisted(() => ({
  repoPath: "E:/repo",
  diffViewMode: "inline" as const,
  setDiffViewMode: vi.fn(),
}));

vi.mock("../../store/app", () => ({
  useAppStore: (selector: (state: typeof mockStore) => unknown) => selector(mockStore),
}));

vi.mock("./DiffSurfaceView", () => ({
  TextDiffSurfaceView: () => createElement("div", null, "text surface"),
  useFileContentOrEmpty: (_repoPath: string | null, path: string, ref: { id?: string } | null) => ({
    data: {
      path,
      text:
        ref?.id === "new"
          ? "| Name | Details |\n| --- | --- |\n| New | `x|y` |"
          : "| Name | Details |\n| --- | --- |\n| Old | `x|y` |",
      encoding: "utf-8",
      isBinary: false,
      omitted: false,
    },
    isError: false,
  }),
}));

import { MarkdownDiffView } from "./MarkdownDiffView";

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.clearAllMocks();
});

it("renders GFM tables with thead/tbody and inline code in the preview", async () => {
  await act(async () =>
    root.render(
      createElement(MarkdownDiffView, {
        target: {
          path: "README.md",
          originalPath: "README.md",
          originalRef: { kind: "commit", id: "old" },
          modifiedPath: "README.md",
          modifiedRef: { kind: "commit", id: "new" },
        },
      }),
    ),
  );

  expect(container.querySelector("table")).not.toBeNull();
  expect(container.querySelector("thead")).not.toBeNull();
  expect(container.querySelector("tbody")).not.toBeNull();
  // modified ブロックは旧表/新表の2つを上下に描く。
  expect(container.querySelectorAll("tbody tr")).toHaveLength(2);
  expect(container.querySelector("code")?.textContent).toBe("x|y");
  expect(container.textContent).toContain("New");
});
