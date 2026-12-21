// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { installReorderPointer, useWorkspaceDrop } from "./useWorkspaceDrop";
import { useAppStore } from "../../store/app";

const mock = vi.hoisted(() => ({ open: vi.fn(), listen: vi.fn(), off: vi.fn() }));
vi.mock("./useOpenWorkspace", () => ({ useOpenWorkspace: () => mock.open }));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true }));
vi.mock("@tauri-apps/api/webview", () => ({ getCurrentWebview: () => ({ onDragDropEvent: mock.listen }) }));
afterEach(() => { vi.restoreAllMocks(); document.body.replaceChildren(); });

it("routes a native multi-drop through the unified opener in order", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  mock.listen.mockResolvedValue(mock.off);
  mock.open.mockResolvedValue(true);
  const root = createRoot(document.createElement("div"));
  function Probe() { useWorkspaceDrop(); return null; }
  await act(async () => root.render(createElement(Probe)));
  try {
    const event = mock.listen.mock.calls[0][0];
    useAppStore.getState().setRepoOpenModalOpen(true);
    const paths = ["C:/folder", "C:/repo", "C:/file.psd"];
    await act(async () => event({ payload: { type: "enter", paths } }));
    expect(mock.open).not.toHaveBeenCalled();
    await act(async () => event({ payload: { type: "drop", paths } }));
    expect(mock.open.mock.calls.map(([path]) => path)).toEqual(paths);
    expect(useAppStore.getState().repoOpenModalOpen).toBe(false);
  } finally {
    await act(async () => root.unmount());
  }
  expect(mock.off).toHaveBeenCalledOnce();
});

it.each(["tab", "column"])("keeps %s reordering separate from native drops", (kind) => {
  const source = document.body.appendChild(document.createElement("div"));
  const target = document.body.appendChild(document.createElement("div"));
  source.dataset.reorder = kind;
  target.dataset.reorderTarget = kind;
  vi.spyOn(document, "elementFromPoint").mockReturnValue(target);
  const seen: string[] = [];
  for (const name of ["dragstart", "dragover", "drop", "dragend"]) {
    document.body.addEventListener(name, () => seen.push(name), { once: true });
  }
  const dispose = installReorderPointer();
  const fire = (type: string, x: number) => source.dispatchEvent(new PointerEvent(type, {
    bubbles: true, button: 0, clientX: x, isPrimary: true, pointerId: 1,
  }));
  try {
    fire("pointerdown", 10);
    fire("pointermove", 12);
    expect(seen).toEqual([]);
    fire("pointermove", 50);
    fire("pointerup", 50);
    expect(seen).toEqual(["dragstart", "dragover", "drop", "dragend"]);
  } finally {
    dispose();
  }
});
