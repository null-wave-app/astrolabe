// @vitest-environment happy-dom
import { testWheelEvent } from "./testWheelEvent";
import { act, createElement, useState, type CSSProperties } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vitest";

import { useImagePanZoom, type ImagePanZoomState } from "./useImagePanZoom";

function Harness({ resetKey = "image" }: { resetKey?: string }) {
  const panZoom = useImagePanZoom({ resetKey });
  return createElement(
    "div",
    {
      "data-testid": "viewport",
      style: panZoom.viewportStyle,
      ...panZoom.handlers,
    },
    createElement("img", { "data-testid": "image", style: panZoom.transformStyle as CSSProperties }),
  );
}

function SharedHarness() {
  const [shared, setShared] = useState<ImagePanZoomState>({ scale: 1, x: 0, y: 0 });
  const before = useImagePanZoom({ sharedState: shared, onSharedStateChange: setShared });
  const after = useImagePanZoom({ sharedState: shared, onSharedStateChange: setShared });
  const viewport = (panZoom: ReturnType<typeof useImagePanZoom>, testId: string) => createElement(
    "div",
    { "data-testid": testId, style: panZoom.viewportStyle, ...panZoom.handlers },
    createElement("img", { style: panZoom.transformStyle }),
  );
  return createElement("div", null, viewport(before, "shared-before"), viewport(after, "shared-after"));
}

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

it("zooms around the wheel position and pans by dragging", async () => {
  await act(async () => root.render(createElement(Harness)));
  const viewport = container.querySelector<HTMLElement>("[data-testid=viewport]")!;
  const image = container.querySelector<HTMLElement>("[data-testid=image]")!;
  viewport.getBoundingClientRect = () => ({
    left: 0, top: 0, width: 200, height: 100,
    right: 200, bottom: 100, x: 0, y: 0, toJSON: () => ({}),
  });
  await act(async () => {
    viewport.dispatchEvent(testWheelEvent(-100, 100, 50));
  });
  expect(image.style.transform).toMatch(/scale\(1\.1/);

  await act(async () => root.render(createElement(Harness, { resetKey: "after-wheel" })));
  const dragViewport = container.querySelector<HTMLElement>("[data-testid=viewport]")!;
  const dragImage = container.querySelector<HTMLElement>("[data-testid=image]")!;

  const pointerEvent = (type: string, values: Record<string, number>) => {
    const event = new MouseEvent(type, { bubbles: true });
    for (const [key, value] of Object.entries(values)) {
      Object.defineProperty(event, key, { configurable: true, value });
    }
    return event;
  };
  await act(async () => dragViewport.dispatchEvent(pointerEvent("pointerdown", {
    button: 0, pointerId: 1, clientX: 10, clientY: 10,
  })));
  await act(async () => dragViewport.dispatchEvent(pointerEvent("pointermove", {
    pointerId: 1, clientX: 35, clientY: 30,
  })));
  await act(async () => dragViewport.dispatchEvent(pointerEvent("pointerup", { pointerId: 1 })));
  expect(dragImage.style.transform).toContain("translate3d(25px, 20px");
});

it("resets pan and zoom when the image key changes", async () => {
  await act(async () => root.render(createElement(Harness, { resetKey: "first" })));
  const viewport = container.querySelector<HTMLElement>("[data-testid=viewport]")!;
  const image = container.querySelector<HTMLElement>("[data-testid=image]")!;
  await act(async () => viewport.dispatchEvent(testWheelEvent(-200)));
  expect(image.style.transform).not.toContain("scale(1)");

  await act(async () => root.render(createElement(Harness, { resetKey: "second" })));
  expect(image.style.transform).toBe("translate3d(0px, 0px, 0) scale(1)");
});

it("propagates a wheel zoom to both panes when a shared viewport is supplied", async () => {
  await act(async () => root.render(createElement(SharedHarness)));
  const before = container.querySelector<HTMLElement>("[data-testid=shared-before]")!;
  const after = container.querySelector<HTMLElement>("[data-testid=shared-after]")!;
  before.getBoundingClientRect = () => ({
    left: 0, top: 0, width: 200, height: 100,
    right: 200, bottom: 100, x: 0, y: 0, toJSON: () => ({}),
  });
  await act(async () => {
    before.dispatchEvent(testWheelEvent(-100, 100, 50));
  });
  expect(before.querySelector("img")?.getAttribute("style")).toMatch(/scale\(1\.1/);
  expect(after.querySelector("img")?.getAttribute("style")).toMatch(/scale\(1\.1/);
});
