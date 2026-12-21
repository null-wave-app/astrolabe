// @vitest-environment happy-dom
import { testWheelEvent } from "../common/testWheelEvent";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { MediaCompareBody } from "./MediaDiffView";

type VideoMock = {
  play: ReturnType<typeof vi.fn>;
  pause: ReturnType<typeof vi.fn>;
  getCurrentTime: () => number;
  isPaused: () => boolean;
};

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

function installVideoMock(video: HTMLVideoElement, duration: number): VideoMock {
  let currentTime = 0;
  let paused = true;

  Object.defineProperty(video, "duration", {
    configurable: true,
    get: () => duration,
  });
  Object.defineProperty(video, "currentTime", {
    configurable: true,
    get: () => currentTime,
    set: (value: number) => {
      currentTime = Number(value);
    },
  });
  Object.defineProperty(video, "paused", {
    configurable: true,
    get: () => paused,
  });

  const play = vi.fn(async () => {
    paused = false;
    video.dispatchEvent(new Event("play"));
  });
  const pause = vi.fn(() => {
    paused = true;
    video.dispatchEvent(new Event("pause"));
  });
  Object.defineProperty(video, "play", { configurable: true, value: play });
  Object.defineProperty(video, "pause", { configurable: true, value: pause });

  return {
    play,
    pause,
    getCurrentTime: () => currentTime,
    isPaused: () => paused,
  };
}

function videos() {
  return [...host.querySelectorAll<HTMLVideoElement>("video")];
}

function viewports() {
  return videos().map((video) => video.closest<HTMLElement>("[data-image-zoom]")!);
}

function controls() {
  return [...host.querySelectorAll<HTMLElement>("[data-image-viewport-control]")];
}

function comparisonButton(label: string) {
  return [...host.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === label)!;
}

function fireMetadata(video: HTMLVideoElement) {
  video.dispatchEvent(new Event("loadedmetadata", { bubbles: true }));
}

function changeSeek(index: number, value: number) {
  const input = controls()[index].querySelector<HTMLInputElement>('input[aria-label="シーク"]')!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, String(value));
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

function setViewportRect(viewport: HTMLElement) {
  viewport.getBoundingClientRect = () => ({
    left: 0,
    top: 0,
    width: 320,
    height: 180,
    right: 320,
    bottom: 180,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  });
}

async function renderBoth() {
  await act(async () =>
    root.render(
      createElement(MediaCompareBody, {
        kind: "video",
        original: { present: true, loading: false, url: "before.mp4" },
        modified: { present: true, loading: false, url: "after.mp4" },
      }),
    ),
  );
  const [before, after] = videos();
  const beforeMock = installVideoMock(before, 12);
  const afterMock = installVideoMock(after, 7);
  await act(async () => {
    fireMetadata(before);
    fireMetadata(after);
  });
  return { before, after, beforeMock, afterMock };
}

it("synchronizes either video by default, including zoom, playback, and seeking", async () => {
  const { before, after, beforeMock, afterMock } = await renderBoth();
  const [beforeViewport, afterViewport] = viewports();
  setViewportRect(beforeViewport);
  setViewportRect(afterViewport);

  expect(comparisonButton("同期").getAttribute("aria-pressed")).toBe("true");
  expect(comparisonButton("個別操作").getAttribute("aria-pressed")).toBe("false");
  expect(host.querySelector('video[aria-label="動画"]')).not.toBeNull();
  expect(controls()[0].querySelector<HTMLInputElement>('input[aria-label="シーク"]')!.max).toBe("12");
  expect(controls()[1].querySelector<HTMLInputElement>('input[aria-label="シーク"]')!.max).toBe("7");

  await act(async () => afterViewport.dispatchEvent(testWheelEvent(-100, 160, 90)));
  expect(before.style.transform).toBe(after.style.transform);
  expect(after.style.transform).not.toBe("translate3d(0px, 0px, 0) scale(1)");

  const reset = beforeViewport.querySelector<HTMLButtonElement>('button[title="倍率と位置を初期状態に戻す"]')!;
  await act(async () => reset.click());
  expect(before.style.transform).toBe("translate3d(0px, 0px, 0) scale(1)");
  expect(after.style.transform).toBe(before.style.transform);

  await act(async () => controls()[0].querySelector<HTMLButtonElement>('[aria-label="再生"]')!.click());
  expect(beforeMock.play).toHaveBeenCalledTimes(1);
  expect(afterMock.play).toHaveBeenCalledTimes(1);
  expect(controls()[0].querySelector('[aria-label="一時停止"]')).not.toBeNull();
  expect(controls()[1].querySelector('[aria-label="一時停止"]')).not.toBeNull();

  await act(async () => controls()[1].querySelector<HTMLButtonElement>('[aria-label="一時停止"]')!.click());
  expect(beforeMock.pause).toHaveBeenCalledTimes(1);
  expect(afterMock.pause).toHaveBeenCalledTimes(1);
  expect(controls()[0].querySelector('[aria-label="再生"]')).not.toBeNull();
  expect(controls()[1].querySelector('[aria-label="再生"]')).not.toBeNull();

  await act(async () => changeSeek(1, 5));
  expect(beforeMock.getCurrentTime()).toBe(5);
  expect(afterMock.getCurrentTime()).toBe(5);
  await act(async () => changeSeek(0, 10));
  expect(beforeMock.getCurrentTime()).toBe(10);
  expect(afterMock.getCurrentTime()).toBe(7);
});

it("keeps individual controls independent and re-syncs to the before video", async () => {
  const { before, after, beforeMock, afterMock } = await renderBoth();
  const [beforeViewport, afterViewport] = viewports();
  setViewportRect(beforeViewport);
  setViewportRect(afterViewport);

  await act(async () => comparisonButton("個別操作").click());
  expect(comparisonButton("個別操作").getAttribute("aria-pressed")).toBe("true");

  await act(async () => afterViewport.dispatchEvent(testWheelEvent(-100, 160, 90)));
  const afterOnlyTransform = after.style.transform;
  expect(before.style.transform).toBe("translate3d(0px, 0px, 0) scale(1)");
  expect(afterOnlyTransform).not.toBe(before.style.transform);

  await act(async () => beforeViewport.dispatchEvent(testWheelEvent(-100, 160, 90)));
  expect(before.style.transform).toBe(afterOnlyTransform);
  expect(after.style.transform).toBe(afterOnlyTransform);
  await act(async () => beforeViewport.querySelector<HTMLButtonElement>('button[title="倍率と位置を初期状態に戻す"]')!.click());
  expect(before.style.transform).toBe("translate3d(0px, 0px, 0) scale(1)");
  expect(after.style.transform).toBe(afterOnlyTransform);

  await act(async () => changeSeek(0, 3));
  expect(beforeMock.getCurrentTime()).toBe(3);
  expect(afterMock.getCurrentTime()).toBe(0);
  await act(async () => controls()[0].querySelector<HTMLButtonElement>('[aria-label="再生"]')!.click());
  expect(beforeMock.play).toHaveBeenCalledTimes(1);
  expect(afterMock.play).not.toHaveBeenCalled();
  await act(async () => controls()[0].querySelector<HTMLButtonElement>('[aria-label="一時停止"]')!.click());
  expect(beforeMock.pause).toHaveBeenCalledTimes(1);
  expect(afterMock.pause).not.toHaveBeenCalled();

  await act(async () => afterViewport.dispatchEvent(testWheelEvent(-200, 160, 90)));
  await act(async () => changeSeek(1, 1));
  expect(afterMock.getCurrentTime()).toBe(1);
  expect(beforeMock.getCurrentTime()).toBe(3);

  await act(async () => comparisonButton("同期").click());
  expect(comparisonButton("同期").getAttribute("aria-pressed")).toBe("true");
  expect(after.style.transform).toBe(before.style.transform);
  expect(afterMock.getCurrentTime()).toBe(beforeMock.getCurrentTime());
  expect(afterMock.getCurrentTime()).toBe(3);
  expect(afterMock.play).not.toHaveBeenCalled();
});

it("does not show sync toggles for a single video", async () => {
  await act(async () =>
    root.render(
      createElement(MediaCompareBody, {
        kind: "video",
        original: { present: false, loading: false, url: null },
        modified: { present: true, loading: false, url: "after.mp4" },
      }),
    ),
  );
  const video = host.querySelector<HTMLVideoElement>("video")!;
  installVideoMock(video, 7);
  await act(async () => fireMetadata(video));

  expect(videos()).toHaveLength(1);
  expect([...host.querySelectorAll("button")].some((button) => button.textContent === "同期")).toBe(false);
  expect([...host.querySelectorAll("button")].some((button) => button.textContent === "個別操作")).toBe(false);
  expect(video.getAttribute("aria-label")).toBe("動画");
});

it("corrects playback drift, holds the shorter video and resumes it after seeking back", async () => {
  const { before, after, afterMock } = await renderBoth();
  await act(async () => controls()[1].querySelector<HTMLButtonElement>('[aria-label="再生"]')!.click());
  before.currentTime = 2;
  after.currentTime = 1.6;
  await act(async () => { before.dispatchEvent(new Event("timeupdate")); });
  expect(after.currentTime).toBe(2);
  await act(async () => changeSeek(0, 9));
  expect(afterMock.isPaused()).toBe(true);
  expect(after.currentTime).toBe(7);
  expect(before.paused).toBe(false);
  await act(async () => changeSeek(1, 4));
  expect(afterMock.isPaused()).toBe(false);
  expect(before.currentTime).toBe(4);
});

it("aligns drag offsets and resumes the before timeline when reconnecting during playback", async () => {
  const { before, after } = await renderBoth();
  const viewport = viewports()[0];
  const pointer = (type: string, clientX: number, clientY: number) => {
    const event = new MouseEvent(type, { bubbles: true, button: 0, clientX, clientY });
    Object.defineProperty(event, "pointerId", { value: 1 });
    viewport.dispatchEvent(event);
  };
  await act(async () => {
    pointer("pointerdown", 10, 20);
    pointer("pointermove", 35, 30);
    pointer("pointerup", 35, 30);
  });
  expect(before.style.transform).toContain("translate3d(25px, 10px");
  expect(after.style.transform).toBe(before.style.transform);
  await act(async () => comparisonButton("個別操作").click());
  await act(async () => changeSeek(0, 4));
  await act(async () => controls()[0].querySelector<HTMLButtonElement>('[aria-label="再生"]')!.click());
  await act(async () => comparisonButton("同期").click());
  expect(after.currentTime).toBe(4);
  expect(after.paused).toBe(false);
});
