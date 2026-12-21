// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useAppStore } from "../../store/app";
import { SettingsModal } from "./SettingsModal";

vi.mock("../../surfaces/MonacoDiffSurface", () => ({ setEditorOptions: vi.fn() }));

it("previews a slider drag, commits on release and follows external zoom changes", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const original = useAppStore.getState();
  try {
    await act(async () => root.render(createElement(SettingsModal, { open: true, onClose: vi.fn() })));
    const slider = host.querySelector<HTMLInputElement>('input[aria-label="UI スケール"]')!;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      setValue.call(slider, "1.35");
      slider.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(host.querySelector("output")?.textContent).toBe("135%");
    expect(useAppStore.getState().uiScale).toBe(1);
    await act(async () => { slider.dispatchEvent(new PointerEvent("pointerup", { bubbles: true })); });
    expect(useAppStore.getState().uiScale).toBe(1.35);
    await act(async () => original.setUiScale(0.95));
    expect(slider.value).toBe("0.95");
    await act(async () => { [...host.querySelectorAll("button")].find(b => b.textContent === "100%")!.click(); });
    expect(useAppStore.getState().uiScale).toBe(1);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    useAppStore.setState(original);
    localStorage.clear();
  }
});
