// @vitest-environment happy-dom
import { testWheelEvent } from "../common/testWheelEvent";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";

import { MediaCompareBody } from "./MediaDiffView";

it("keeps both pages aligned by default and remembers per-page zoom in individual mode", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement("div");
  const root = createRoot(host);
  const button = (label: string) => [...host.querySelectorAll("button")].find((item) => item.textContent === label)!;
  const image = (alt: string) => host.querySelector<HTMLImageElement>(`img[alt="${alt}"]`)!;
  const page = () => host.querySelector<HTMLElement>('[aria-label="変更前/変更後を切り替え"]')!;
  const zoom = () => page().dispatchEvent(testWheelEvent(-100));
  try {
    await act(async () => root.render(createElement(MediaCompareBody, {
      kind: "image",
      original: { present: true, loading: false, url: "before.png" },
      modified: { present: true, loading: false, url: "after.png" },
    })));
    await act(async () => button("ページ").click());
    expect(button("同期").getAttribute("aria-pressed")).toBe("true");
    await act(async () => zoom());
    const synced = image("変更後").style.transform;
    expect(synced).toContain("scale(1.1");
    expect(image("変更前").style.transform).toBe(synced);
    await act(async () => button("個別操作").click());
    expect(image("変更後").style.transform).toBe(synced);
    await act(async () => zoom());
    const modified = image("変更後").style.transform;
    expect(modified).not.toBe(synced);
    await act(async () => page().click());
    expect(image("変更前").style.transform).toBe(synced);
    await act(async () => page().click());
    expect(image("変更後").style.transform).toBe(modified);
  } finally {
    await act(async () => root.unmount());
  }
});

it.each(["単一", "ワイプ", "ページ", "並べて"])("keeps %s framing across PSD recomposition but resets for another file", async (mode) => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement("div");
  const root = createRoot(host);
  const render = (viewportKey: string, url: string) => root.render(createElement(MediaCompareBody, {
    kind: "image", viewportKey,
    original: { present: mode !== "単一", loading: false, url: mode === "単一" ? null : "old.png" },
    modified: { present: true, loading: false, url },
  }));
  const button = (name: string) => [...host.querySelectorAll("button")].find(b => b.textContent === name)!;
  const img = () => host.querySelector<HTMLImageElement>('img[src="layer.png"],img[src="changed.png"]')!;
  const zoom = () => { img().dispatchEvent(testWheelEvent(-100, 30)); };
  try {
    await act(async () => render("a.psd", "layer.png"));
    if (mode !== "単一") await act(async () => button(mode).click());
    const initial = img().style.transform;
    await act(async () => zoom());
    const moved = img().style.transform;
    expect(moved).not.toBe(initial);
    expect(moved).not.toContain("NaN");
    expect(moved).not.toContain("translate3d(0px, 0px");
    await act(async () => render("a.psd", "changed.png"));
    expect(img().style.transform).toBe(moved);
    await act(async () => button("初期位置に戻す").click());
    expect(img().style.transform).toBe(initial);
    expect(img().classList.contains("hidden")).toBe(false);
    await act(async () => zoom());
    await act(async () => render("b.psd", "changed.png"));
    expect(img().style.transform).toBe(initial);
  } finally {
    await act(async () => root.unmount());
  }
});
