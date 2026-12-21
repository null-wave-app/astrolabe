// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useAppStore } from "../../store/app";
import { persistTitleBarShortcuts } from "../../lib/titleBarShortcuts";
import { TitleBar } from "./TitleBar";

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ isMaximized: async () => false, onResized: async () => () => {} }),
}));
vi.mock("./SettingsModal", () => ({ SettingsModal: () => null }));

it("keeps Settings, applies preferences live and suppresses inapplicable workspace actions", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement("div");
  const root = createRoot(host);
  const original = useAppStore.getState();
  const has = (label: string) => Boolean(host.querySelector('[aria-label="' + label + '"]'));
  const labels = ["アプリ設定", "ファイル名で検索", "ファイル内容を検索", "ブランチ差分", "ターミナル"];
  try {
    useAppStore.getState().setRepoPath("C:/repo");
    await act(async () => root.render(createElement(TitleBar)));
    expect(labels.filter(has)).toEqual(["アプリ設定"]);
    await act(async () => { persistTitleBarShortcuts({fileSearch:true, fullTextSearch:true, branchDiff:true, terminal:true}); });
    expect(labels.filter(has)).toEqual(labels);
    await act(async () => useAppStore.getState().setRepoPath("folder:C:/tmp"));
    expect(labels.filter(has)).toEqual(labels.filter((label) => label !== "ブランチ差分"));
    await act(async () => useAppStore.getState().setRepoPath("file:C:/tmp/note.md"));
    expect(labels.filter(has)).toEqual(["アプリ設定"]);
  } finally {
    await act(async () => root.unmount());
    useAppStore.setState(original);
    localStorage.clear();
  }
});
