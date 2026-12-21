// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useAppStore } from "../../store/app";
import { useTerminalHotkey } from "./useTerminalHotkey";

function KeyListener() {
  useTerminalHotkey();
  return null;
}

it("toggles from the terminal before xterm consumes the key, then restores the editor", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const editor = document.body.appendChild(document.createElement("input"));
  const terminal = document.body.appendChild(document.createElement("textarea"));
  terminal.dataset.terminalPanel = "";
  const received = vi.fn();
  terminal.addEventListener("keydown", received);
  vi.spyOn(editor, "getClientRects").mockReturnValue([editor.getBoundingClientRect()] as unknown as DOMRectList);
  const original = useAppStore.getState();
  useAppStore.setState({ repoPath: "repo", terminalOpen: false });
  const at = (repeat = false) => new KeyboardEvent("keydown", {
    key: "@", ctrlKey: true, bubbles: true, cancelable: true, repeat,
  });
  try {
    await act(async () => root.render(createElement(KeyListener)));
    editor.focus();
    editor.dispatchEvent(at());
    expect(useAppStore.getState().terminalOpen).toBe(true);
    terminal.focus();
    terminal.dispatchEvent(at(true));
    expect(useAppStore.getState().terminalOpen).toBe(true);
    terminal.dispatchEvent(at());
    expect(received).not.toHaveBeenCalled();
    expect(useAppStore.getState().terminalOpen).toBe(false);
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    expect(document.activeElement).toBe(editor);
  } finally {
    await act(async () => root.unmount());
    useAppStore.setState(original, true);
    editor.remove(); terminal.remove(); host.remove();
    vi.restoreAllMocks();
  }
});
