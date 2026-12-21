// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { ShortcutHelp } from "./ShortcutHelp";

it("opens the shortcut list with Ctrl+/ and dismisses it with Escape or Ctrl+/", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const press = (key: string, ctrlKey = false) =>
    window.dispatchEvent(new KeyboardEvent("keydown", { key, ctrlKey, cancelable: true }));
  try {
    await act(async () => root.render(createElement(ShortcutHelp)));
    const dialog = host.querySelector("dialog")!;
    expect(press("/", true)).toBe(false);
    expect(dialog.open).toBe(true);
    expect(dialog.textContent).toContain("ファイル名で検索");
    expect(dialog.querySelectorAll("section")).toHaveLength(3);
    expect(dialog.textContent).toContain("グローバル");
    expect(dialog.textContent).toContain("モーダル");
    expect(dialog.textContent).toContain("Console");
    press("Escape");
    expect(dialog.open).toBe(false);
    press("/", true);
    press("/", true);
    expect(dialog.open).toBe(false);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
