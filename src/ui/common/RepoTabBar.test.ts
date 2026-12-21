// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import { useAppStore } from "../../store/app";
import { RepoTabBar } from "./RepoTabBar";

vi.mock("./RepoOpenModal", () => ({ RepoOpenModal: () => null }));
vi.mock("../hooks/useGitError", () => ({ useGitErrorHandler: () => vi.fn() }));
vi.mock("../../services", () => ({ workspace: { openRepo: vi.fn() } }));

it.each(["left", "top"] as const)("reveals only the current repository on request (%s)", async (orientation) => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const initial = useAppStore.getState();
  const scroll = vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(() => {});
  const current = "E:/one/project";
  const other = "E:/two/project";
  try {
    useAppStore.setState({
      repoPath: current, repoTabs: [other, current],
      tabGroups: ["a", "b"].map((id, colorIndex) => ({ id, name: id, collapsed: true, colorIndex })),
      tabGroupAssignments: { [current]: "a", [other]: "b" },
    });
    await act(async () => root.render(createElement(QueryClientProvider, { client: new QueryClient() },
      createElement(RepoTabBar, { orientation }))));
    const reveal = host.querySelector<HTMLButtonElement>('[aria-label="開いているリポジトリを表示"]')!;
    expect(host.querySelector("[aria-current]")).toBeNull();
    expect(scroll).not.toHaveBeenCalled();
    await act(async () => reveal.click());
    expect(useAppStore.getState().tabGroups.map((g) => g.collapsed)).toEqual([false, true]);
    const tab = host.querySelector("[aria-current]");
    expect(tab?.getAttribute("title")).toBe(current);
    expect(document.activeElement).toBe(tab);
    expect(scroll.mock.contexts[0]).toBe(tab);
    expect(scroll).toHaveBeenCalledWith(orientation === "left"
      ? { block: "center", inline: "nearest" } : { block: "nearest", inline: "center" });
    await act(async () => reveal.click());
    expect(scroll).toHaveBeenCalledTimes(2);
    expect(useAppStore.getState().repoPath).toBe(current);
    await act(async () => useAppStore.setState({ repoPath: null }));
    expect(reveal.disabled).toBe(true);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    scroll.mockRestore();
    useAppStore.setState(initial);
    localStorage.removeItem("gitgui.tabGroups");
  }
});
