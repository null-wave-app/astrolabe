// @vitest-environment happy-dom
import { testWheelEvent } from "../common/testWheelEvent";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: vi.fn() }));
import { ImageDiffMap } from "./ImageDiffMap";

class TestWorker {
  static instances: TestWorker[] = [];
  onmessage: ((event: unknown) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  terminate = vi.fn();
  postMessage = vi.fn();
  constructor() { TestWorker.instances.push(this); }
  done() {
    this.onmessage?.({ data: { type: "done", blob: new Blob(["png"]), width: 2, height: 1, changedPixels: 1 } });
  }
}
let root: Root;
let container: HTMLDivElement;
const createUrl = vi.fn();
const revokeUrl = vi.fn();
async function render(before = "before") {
  await act(async () => root.render(createElement(ImageDiffMap, { before, after: "after" })));
}
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  TestWorker.instances = [];
  createUrl.mockReset().mockReturnValue("blob:map");
  revokeUrl.mockReset();
  vi.stubGlobal("Worker", TestWorker);
  vi.spyOn(URL, "createObjectURL").mockImplementation(createUrl);
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(revokeUrl);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("terminates stale work and ignores its result when image changes", async () => {
  await render();
  const first = TestWorker.instances[0];
  await render("new-before");
  expect(first.terminate).toHaveBeenCalledOnce();
  await act(async () => first.done());
  expect(createUrl).not.toHaveBeenCalled();
  await act(async () => TestWorker.instances[1].done());
  expect(container.textContent).toContain("変更: 1 px");
  expect(container.querySelector("img")?.getAttribute("src")).toBe("blob:map");
});

it("revokes the generated image and terminates worker on unmount", async () => {
  await render();
  const worker = TestWorker.instances[0];
  await act(async () => worker.done());
  await act(async () => root.unmount());
  expect(worker.terminate).toHaveBeenCalledOnce();
  expect(revokeUrl).toHaveBeenCalledWith("blob:map");
});

it("shows worker failure and retry starts a new job", async () => {
  await render();
  await act(async () => TestWorker.instances[0].onerror?.({ message: "unsupported canvas" }));
  expect(container.textContent).toContain("unsupported canvas");
  await act(async () => container.querySelector("button")!.click());
  expect(TestWorker.instances).toHaveLength(2);
  expect(TestWorker.instances[0].terminate).toHaveBeenCalledOnce();
});

it("preserves framing while a PSD map is recalculated and lets 全体 restore the fit", async () => {
  const draw = async (before: string) => {
    await act(async () => root.render(createElement(ImageDiffMap, {
      viewportKey: "layers.psd", before, after: "after",
    })));
    await act(async () => TestWorker.instances[TestWorker.instances.length - 1].done());
  };
  const picture = () => container.querySelector("img")!;
  await draw("before");
  const initial = picture().style.transform;
  await act(async () => {
    picture().dispatchEvent(testWheelEvent(-100, 0, 20));
  });
  const moved = picture().style.transform;
  expect(moved).not.toBe(initial);
  expect(moved).not.toContain("NaN");
  expect(moved).not.toContain("translate3d(0px, 0px");
  await draw("another-layer");
  expect(picture().style.transform).toBe(moved);
  await act(async () => [...container.querySelectorAll("button")].find(b => b.textContent === "全体")!.click());
  expect(picture().style.transform).toBe(initial);
});
