// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({ opened: vi.fn() }));
vi.mock("../../store/app", () => ({
  useAppStore: (selector: (state: Record<string, unknown>) => unknown) => selector({
    repoPath: "C:\\work\\repo",
    setRepoSettingsOpen: mock.opened,
  }),
}));
vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({}),
  useMutation: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("../hooks/useGitError", () => ({ useGitErrorHandler: () => vi.fn() }));
vi.mock("./SyncActions", () => ({ SyncActions: () => createElement("span", null, "Fetch Pull Push") }));
vi.mock("./NameInputDialog", () => ({ NameInputDialog: () => null }));
import { GitOpsToolbar } from "./GitOpsToolbar";

it("keeps the repository settings action inside the repo toolbar before sync actions", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  mock.opened.mockReset();
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(GitOpsToolbar)));
    const gear = host.querySelector<HTMLButtonElement>('button[aria-label="リポジトリ設定"]');
    expect(gear).not.toBeNull();
    expect(host.firstElementChild?.firstElementChild).toBe(gear);
    await act(async () => gear!.click());
    expect(mock.opened).toHaveBeenCalledWith(true);
  } finally {
    await act(async () => root.unmount());
  }
});
