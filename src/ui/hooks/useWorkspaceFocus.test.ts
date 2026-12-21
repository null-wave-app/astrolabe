// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

import { focusWhenPreviewIsActive, focusWorkspacePage, useWorkspaceFocus } from "./useWorkspaceFocus";

function Listener() {
  useWorkspaceFocus();
  return null;
}

it("uses Ctrl+Shift+Arrow for scopes while preserving plain Ctrl+Arrow native handling", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host.appendChild(document.createElement("div")));
  const scope = (name: string, rect: DOMRect) => {
    const el = host.appendChild(document.createElement("div"));
    el.dataset.workspaceScope = name;
    el.tabIndex = -1;
    el.getBoundingClientRect = () => rect;
    el.getClientRects = () => [rect] as unknown as DOMRectList;
    return el;
  };
  const sidebar = scope("sidebar", new DOMRect(0, 0, 160, 500));
  const main = scope("content", new DOMRect(168, 0, 500, 350));
  const terminal = scope("terminal", new DOMRect(168, 358, 500, 142));
  const input = sidebar.appendChild(document.createElement("input"));
  const xterm = terminal.appendChild(document.createElement("div"));
  xterm.className = "xterm";
  const terminalInput = xterm.appendChild(document.createElement("textarea"));
  terminalInput.className = "xterm-helper-textarea";
  const press = (key: string, shiftKey = false) => document.activeElement!.dispatchEvent(
    new KeyboardEvent("keydown", { key, ctrlKey: true, shiftKey, bubbles: true, cancelable: true }),
  );
  try {
    await act(async () => root.render(createElement(Listener)));
    sidebar.focus();
    expect(press("ArrowRight")).toBe(true);
    expect(document.activeElement).toBe(sidebar);
    expect(press("ArrowRight", true)).toBe(false);
    expect(document.activeElement).toBe(main);
    expect(main.hasAttribute("data-workspace-focused")).toBe(true);
    expect(press("ArrowDown", true)).toBe(false);
    expect(document.activeElement).toBe(terminalInput);
    expect(main.hasAttribute("data-workspace-focused")).toBe(false);
    sidebar.focus();
    expect(press("ArrowRight", true)).toBe(false);
    expect(document.activeElement).toBe(main);
    input.focus();
    expect(press("ArrowRight")).toBe(true);
    expect(document.activeElement).toBe(input);
    expect(terminal.hasAttribute("data-workspace-focused")).toBe(false);
    terminalInput.focus();
    expect(press("ArrowRight")).toBe(true);
    expect(document.activeElement).toBe(terminalInput);
    expect(press("ArrowUp", true)).toBe(false);
    expect(document.activeElement).toBe(main);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("selects the first available file when entering the Explorer scope", () => {
  const scope = document.body.appendChild(document.createElement("div"));
  scope.dataset.workspaceScope = "explorer";
  const rect = new DOMRect(0, 0, 100, 100);
  scope.getClientRects = () => [rect] as unknown as DOMRectList;
  const folder = scope.appendChild(document.createElement("button"));
  folder.dataset.workspaceEntry = "folder";
  const file = scope.appendChild(document.createElement("button"));
  file.dataset.workspaceEntry = "file";
  file.dataset.workspaceActivate = "";
  folder.getClientRects = file.getClientRects = scope.getClientRects;
  let selected = false;
  file.addEventListener("click", () => { selected = true; });
  try {
    focusWorkspacePage("explorer");
    expect(document.activeElement).toBe(file);
    expect(selected).toBe(true);
  } finally {
    scope.remove();
  }
});

it("moves between the two file lists rather than focusing their shared parent", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host.appendChild(document.createElement("div")));
  const region = (parent: HTMLElement, name: string, rect: DOMRect) => {
    const node = parent.appendChild(document.createElement("div"));
    node.dataset.workspaceScope = name;
    node.tabIndex = -1;
    node.getBoundingClientRect = () => rect;
    node.getClientRects = () => [rect] as unknown as DOMRectList;
    return node;
  };
  const staging = region(host, "staging", new DOMRect(0, 0, 300, 400));
  const unstaged = region(staging, "unstaged", new DOMRect(0, 0, 300, 194));
  const staged = region(staging, "staged", new DOMRect(0, 200, 300, 200));
  try {
    await act(async () => root.render(createElement(Listener)));
    focusWorkspacePage("staging");
    expect(document.activeElement).toBe(unstaged);
    unstaged.dispatchEvent(new KeyboardEvent("keydown", {
      key: "ArrowDown", ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true,
    }));
    expect(document.activeElement).toBe(staged);
    expect(staged.hasAttribute("data-workspace-focused")).toBe(true);
    expect(staging.hasAttribute("data-workspace-focused")).toBe(false);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("passes focus to Monaco after loading only while its preview owns focus", () => {
  const preview = document.body.appendChild(document.createElement("section"));
  preview.dataset.workspaceScope = "preview";
  preview.tabIndex = -1;
  const editor = preview.appendChild(document.createElement("div"));
  const other = document.body.appendChild(document.createElement("button"));
  const focusEditor = vi.fn();
  try {
    preview.focus();
    focusWhenPreviewIsActive(editor, focusEditor);
    expect(focusEditor).toHaveBeenCalledTimes(1);
    other.focus();
    focusWhenPreviewIsActive(editor, focusEditor);
    expect(focusEditor).toHaveBeenCalledTimes(1);
  } finally {
    preview.remove();
    other.remove();
  }
});
