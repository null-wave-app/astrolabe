// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useAppStore } from "../../store/app";
import { displayPath, useOpenWorkspace, type OpenWorkspace } from "./useOpenWorkspace";
import { activeTab, getWorkspaceRoot } from "../../lib/workspaceKind";
import { tabTerminal, tabRoot } from "../../lib/workspaceTab";
import { getSavedRepoTabs } from "../../lib/repoTabsPersistence";

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), openRepo: vi.fn(), init: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("../../services", () => ({ workspace: mocks }));
const state = useAppStore.getState;
const initial = state();
let open: OpenWorkspace;
let root: ReturnType<typeof createRoot>;
function Probe() { open = useOpenWorkspace(); return null; }

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.clearAllMocks();
  mocks.invoke.mockImplementation(async (_: string, {path}: {path: string}) => ({
    inputPath: path, kind: path.endsWith(".txt") ? "singleFile" : path === "C:/repo" ? "gitRoot" : "repositorySubdir",
  }));
  mocks.openRepo.mockImplementation(async (path: string) => ({path}));
  mocks.init.mockImplementation(async (path: string) => ({path}));
  root = createRoot(document.createElement("div"));
  await act(async () => root.render(createElement(QueryClientProvider, {client: new QueryClient()}, createElement(Probe))));
});
afterEach(async () => {
  await act(async () => root.unmount());
  useAppStore.setState(initial);
  localStorage.clear();
});

it("opens subfolders and files locally, restores selection and keeps Git inactive", async () => {
  await open("C:/repo/sub");
  expect(getWorkspaceRoot()).toBe("C:/repo/sub");
  state().selectBrowseFile("notes.txt");
  await open("C:/repo/sub/other.txt");
  expect(state().browseSelectedPath).toBe("other.txt");
  expect(getWorkspaceRoot()).toBe("C:/repo/sub");
  expect(state().repoPath).toBeNull();
  await open("C:/repo/sub");
  expect(state().browseSelectedPath).toBe("notes.txt");
  expect(state().repoTabs).toHaveLength(2);
  expect(state().repoTabs.flatMap(tabTerminal)).toEqual([{kind:"folder",path:"C:/repo/sub"}]);
  expect(mocks.openRepo).not.toHaveBeenCalled();
  const saved = getSavedRepoTabs();
  expect(saved.activePath).toBe("folder:C:/repo/sub");
  state().restoreRepoTabs(saved.paths, "file:C:/repo/sub/other.txt");
  expect(state().browseSelectedPath).toBe("other.txt");
  expect(state().repoPath).toBeNull();
});
it("distinguishes an explicit folder tab from a repository at the same location", async () => {
  await open("C:/repo");
  await open("C:/repo", "folder");
  expect(mocks.openRepo).toHaveBeenCalledTimes(1);
  expect(state().repoTabs).toEqual(["C:/repo", "folder:C:/repo"]);
  expect(activeTab(state())).toBe("folder:C:/repo");
  state().removeRepoTab("C:/repo");
  expect(getSavedRepoTabs().activePath).toBe("folder:C:/repo");
});
it("converts a folder in place only after successful init, preserving group and position", async () => {
  await open("C:/one");
  const group = state().addTabGroup("work");
  state().assignTabToGroup("folder:C:/one", group);
  await open("C:/two");
  await open("C:/one");
  mocks.init.mockRejectedValueOnce(new Error("denied"));
  expect(await open("C:/one", "init")).toBe(false);
  expect(state().repoTabs[0]).toBe("folder:C:/one");
  await open("C:/one", "init");
  expect(state().repoTabs).toEqual(["C:/one", "folder:C:/two"]);
  expect(state().tabGroupAssignments["C:/one"]).toBe(group);
  expect(state().repoPath).toBe("C:/one");
});
it("preserves Windows and UNC roots", () => {
  expect(displayPath("\\\\?\\C:\\notes.txt")).toBe("C:\\notes.txt");
  expect(displayPath("\\\\?\\UNC\\host\\share")).toBe("\\\\host\\share");
  expect(tabRoot("file:C:\\notes.txt")).toBe("C:\\");
  expect(tabRoot("file:/notes.txt")).toBe("/");
});

it("creates only in plain folders and defers nested init to the folder confirmation", async () => {
  mocks.invoke.mockResolvedValueOnce({ inputPath: "C:/repo/sub", kind: "repositorySubdir", parentRepo: "C:/repo" });
  await open("C:/repo/sub", "create");
  expect(activeTab(state())).toBe("folder:C:/repo/sub");
  expect(mocks.init).not.toHaveBeenCalled();
  expect(mocks.openRepo).not.toHaveBeenCalled();
  await open("C:/repo", "create");
  expect(mocks.openRepo).toHaveBeenCalledWith("C:/repo");
  mocks.invoke.mockResolvedValueOnce({ inputPath: "C:/plain", kind: "nonRepository" });
  await open("C:/plain", "create");
  expect(mocks.init).toHaveBeenCalledExactlyOnceWith("C:/plain");
});
