// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { installUiZoomShortcuts } from "./uiZoomShortcuts";
import { getUiScale, initUiScale } from "./uiScale";
import { useAppStore } from "../store/app";

const zoom = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock("@tauri-apps/api/core", async (original) => ({ ...await original<object>(), isTauri: () => true }));
vi.mock("@tauri-apps/api/webview", () => ({ getCurrentWebview: () => ({ setZoom: zoom }) }));

let remove: () => void;
beforeEach(() => {
  useAppStore.setState({ uiScale: 1 });
  remove = installUiZoomShortcuts();
  zoom.mockClear();
});
afterEach(() => {
  remove();
  localStorage.clear();
  document.body.replaceChildren();
});

function wheel(target: Element, deltaY: number, ctrlKey = true) {
  const event = new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY });
  // Happy DOM omits mouse modifiers on WheelEvent.
  Object.defineProperty(event, "ctrlKey", { value: ctrlKey });
  return target.dispatchEvent(event);
}
function key(key: string, shiftKey = false) {
  return window.dispatchEvent(new KeyboardEvent("keydown", { key, ctrlKey: true, shiftKey, cancelable: true }));
}

it("restores the legacy preference without scaling the root font a second time", async () => {
  localStorage.setItem("gitgui.uiScale", "1.25");
  initUiScale();
  expect(zoom).toHaveBeenCalledWith(1.25);
  expect(document.documentElement.style.getPropertyValue("--ui-scale")).toBeFalsy();
});
it("leaves image, terminal and normal scrolling alone", () => {
  document.body.innerHTML = '<div class="xterm-host"><span/></div><div data-image-zoom><canvas/></div>';
  expect(wheel(document.querySelector("span")!, -100)).toBe(true);
  expect(wheel(document.querySelector("canvas")!, 100)).toBe(true);
  expect(wheel(document.body, 100, false)).toBe(true);
  expect(key("@", true)).toBe(true);
  expect(zoom).not.toHaveBeenCalled();
});
it("shares 5% steps, bounds and reset across inputs", async () => {
  expect(wheel(document.body, -100)).toBe(false);
  expect(getUiScale()).toBe(1.05);
  key("+", true);
  expect(getUiScale()).toBe(1.1);
  key("-");
  expect(getUiScale()).toBe(1.05);
  for (let i = 0; i < 60; i++) key("=");
  expect(getUiScale()).toBe(3);
  for (let i = 0; i < 60; i++) wheel(document.body, 120);
  expect(getUiScale()).toBe(0.5);
  key("0");
  expect(getUiScale()).toBe(1);
  await vi.waitFor(() => expect(zoom).toHaveBeenLastCalledWith(1));
  expect(zoom).toHaveBeenCalledTimes(2);
});
