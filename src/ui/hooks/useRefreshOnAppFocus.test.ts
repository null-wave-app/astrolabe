// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({ invalidate: vi.fn(), transition: null as string | null }));
vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: mock.invalidate }),
}));
vi.mock("../../store/app", () => ({
  useAppStore: { getState: () => ({ repoTransitionPath: mock.transition }) },
}));
import { useRefreshOnAppFocus } from "./useRefreshOnAppFocus";

function Probe() { useRefreshOnAppFocus(); return null; }

it("soft-refreshes once on return, not on mount or during a repo switch", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  mock.invalidate.mockReset().mockResolvedValue(undefined);
  mock.transition = null;
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(Probe)));
    expect(mock.invalidate).not.toHaveBeenCalled();
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(mock.invalidate).not.toHaveBeenCalled();
    await act(async () => {
      window.dispatchEvent(new Event("blur"));
      window.dispatchEvent(new Event("focus"));
      window.dispatchEvent(new Event("focus"));
    });
    expect(mock.invalidate).toHaveBeenCalledTimes(1);
    mock.transition = "C:\\loading";
    await act(async () => {
      window.dispatchEvent(new Event("blur"));
      window.dispatchEvent(new Event("focus"));
    });
    expect(mock.invalidate).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
  }
});
