// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { BranchSwitchGuard } from "./BranchSwitchGuard";

it("disables the workspace and blocks keyboard input until branch switching finishes", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const render = (busy: boolean) => root.render(createElement(BranchSwitchGuard, {
    busy, children: createElement("input", { "aria-label": "編集" }),
  }));
  try {
    await act(async () => render(false));
    const input = host.querySelector("input")!;
    input.focus();
    await act(async () => render(true));
    expect(host.querySelector("[inert]")).not.toBeNull();
    expect(document.activeElement).not.toBe(input);
    expect(host.textContent).toContain("ブランチを切り替えています");
    const key = new KeyboardEvent("keydown", { key: "a", bubbles: true, cancelable: true });
    window.dispatchEvent(key);
    expect(key.defaultPrevented).toBe(true);
    await act(async () => render(false));
    expect(host.querySelector("[inert]")).toBeNull();
    expect(host.textContent).not.toContain("ブランチを切り替えています");
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
