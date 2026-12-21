// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mockOpenDialog = vi.hoisted(() => vi.fn());
const mockStore = vi.hoisted(() => ({
  repoOpenTabCycleRequest: { nonce: 0, delta: 0 },
  cloneRunning: false,
  cloneCancelling: false,
  cloneProgress: null,
  cloneLogLines: [] as string[],
  cloneErrorMessage: null,
  cloneStartedAt: null,
  cloneDestinationPath: null,
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: mockOpenDialog }));
vi.mock("@tauri-apps/api/core", () => ({ Channel: class {}, invoke: vi.fn() }));
vi.mock("../../store/app", () => ({
  useAppStore: (selector: (state: typeof mockStore) => unknown) => selector(mockStore),
}));
vi.mock("../hooks/useOpenRepo", () => ({
  useOpenRepo: () => ({ recentRepos: [], openRepoAsync: vi.fn(), isOpening: false }),
  useInitRepo: () => ({ initRepoAsync: vi.fn(), isInitializing: false }),
}));

import { RepoOpenModal } from "./RepoOpenModal";

let root: Root;
let container: HTMLDivElement;

function buttonByText(text: string): HTMLButtonElement {
  const button = Array.from(container.querySelectorAll("button")).find(
    (candidate) => candidate.textContent?.trim() === text,
  );
  if (!(button instanceof HTMLButtonElement)) throw new Error(`button not found: ${text}`);
  return button;
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  mockOpenDialog.mockReset().mockResolvedValue("C:/projects");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.clearAllMocks();
});

it("keeps the clone tab and selected parent when the parent rerenders after folder selection", async () => {
  await act(async () => root.render(createElement(RepoOpenModal, { open: true, onClose: vi.fn(), onOpenPath: vi.fn() })));
  await act(async () => buttonByText("クローン").click());
  await act(async () => buttonByText("親フォルダを選択").click());

  expect(mockOpenDialog).toHaveBeenCalledWith({ directory: true });
  expect(container.querySelector<HTMLInputElement>('input[placeholder="未選択"]')?.value).toBe("C:/projects");

  // RepoTabBar などの親が inline onClose を新しい参照で渡す再描画を再現する。
  await act(async () => root.render(createElement(RepoOpenModal, { open: true, onClose: vi.fn(), onOpenPath: vi.fn() })));

  expect(container.querySelector<HTMLInputElement>('input[placeholder="未選択"]')?.value).toBe("C:/projects");
  expect(container.querySelector<HTMLInputElement>('input[placeholder="https://github.com/user/repo.git"]')).not.toBeNull();
});

it("resets to the open tab only when the modal is opened again", async () => {
  await act(async () => root.render(createElement(RepoOpenModal, { open: true, onClose: vi.fn(), onOpenPath: vi.fn() })));
  await act(async () => buttonByText("クローン").click());
  await act(async () => root.render(createElement(RepoOpenModal, { open: false, onClose: vi.fn(), onOpenPath: vi.fn() })));
  await act(async () => root.render(createElement(RepoOpenModal, { open: true, onClose: vi.fn(), onOpenPath: vi.fn() })));

  expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe("開く");
});

it("uses the same opener for files and folders, with an explicit folder override", async () => {
  const onOpenPath = vi.fn().mockResolvedValue(true);
  const onClose = vi.fn();
  await act(async () => root.render(createElement(RepoOpenModal, { open: true, onOpenPath, onClose })));
  await act(async () => buttonByText("フォルダを開く").click());
  expect(onOpenPath).toHaveBeenCalledWith("C:/projects", "auto");
  await act(async () => container.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
  await act(async () => buttonByText("フォルダを開く").click());
  expect(onOpenPath).toHaveBeenLastCalledWith("C:/projects", "folder");
  mockOpenDialog.mockResolvedValueOnce("C:/projects/sample.psd");
  await act(async () => buttonByText("ファイルを開く").click());
  expect(onOpenPath).toHaveBeenLastCalledWith("C:/projects/sample.psd", "auto");
  expect(onClose).toHaveBeenCalledTimes(3);
});
