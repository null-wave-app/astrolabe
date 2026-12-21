// @vitest-environment happy-dom
import { testWheelEvent } from "../common/testWheelEvent";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { VideoViewport } from "./VideoViewport";

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

function pointerEvent(type: string, values: Record<string, number>) {
  const event = new MouseEvent(type, { bubbles: true });
  for (const [key, value] of Object.entries(values)) {
    Object.defineProperty(event, key, { configurable: true, value });
  }
  return event;
}

it("keeps the video controls fixed while the picture zooms and pans", async () => {
  await act(async () => root.render(createElement(VideoViewport, { url: "movie.mp4" })));
  const viewport = host.querySelector<HTMLElement>("[data-image-zoom]")!;
  const video = host.querySelector<HTMLVideoElement>("video")!;
  viewport.getBoundingClientRect = () => ({
    left: 0, top: 0, width: 320, height: 180,
    right: 320, bottom: 180, x: 0, y: 0, toJSON: () => ({}),
  });

  await act(async () => viewport.dispatchEvent(testWheelEvent(-100, 160, 90)));
  expect(video.style.transform).toMatch(/scale\(1\.1/);

  await act(async () => viewport.dispatchEvent(pointerEvent("pointerdown", { button: 0, pointerId: 1, clientX: 10, clientY: 10 })));
  await act(async () => viewport.dispatchEvent(pointerEvent("pointermove", { pointerId: 1, clientX: 35, clientY: 30 })));
  await act(async () => viewport.dispatchEvent(pointerEvent("pointerup", { pointerId: 1 })));
  expect(video.style.transform).toContain("translate3d(25px, 20px");
  const play = vi.spyOn(video, "play").mockResolvedValue(undefined);
  await act(async () => viewport.click());
  expect(play).not.toHaveBeenCalled();
  play.mockRestore();
  expect(host.querySelector('[aria-label="再生"]')).not.toBeNull();
  expect(host.querySelector('[aria-label="シーク"]')).not.toBeNull();
  expect(host.querySelector('[aria-label="音量"]')).not.toBeNull();
  expect(host.querySelector('[aria-label="全画面"]')).not.toBeNull();
});

it("returns the viewport to its initial position", async () => {
  await act(async () => root.render(createElement(VideoViewport, { url: "movie.mp4" })));
  const viewport = host.querySelector<HTMLElement>("[data-image-zoom]")!;
  const video = host.querySelector<HTMLVideoElement>("video")!;
  await act(async () => viewport.dispatchEvent(testWheelEvent(-200)));
  expect(video.style.transform).not.toContain("scale(1)");

  await act(async () => (host.querySelector<HTMLButtonElement>('button[title="倍率と位置を初期状態に戻す"]')!).click());
  expect(video.style.transform).toBe("translate3d(0px, 0px, 0) scale(1)");
});

it("uses the video element for the play action", async () => {
  await act(async () => root.render(createElement(VideoViewport, { url: "movie.mp4" })));
  const video = host.querySelector<HTMLVideoElement>("video")!;
  const play = vi.spyOn(video, "play").mockResolvedValue(undefined);
  await act(async () => (host.querySelector<HTMLButtonElement>('[aria-label="再生"]')!).click());
  expect(play).toHaveBeenCalledTimes(1);
  await act(async () => host.querySelector<HTMLElement>("[data-image-zoom]")!.click());
  expect(play).toHaveBeenCalledTimes(2);
  play.mockRestore();
});
