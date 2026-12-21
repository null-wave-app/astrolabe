// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { PsdDocument } from "../browse/psdViewer";

const { sides, layerErrors, readErrors, composites } = vi.hoisted(() => ({
  sides: new Map<string, PsdDocument>(),
  layerErrors: new Set<string>(),
  readErrors: new Set<string>(),
  composites: new Map<string, { previewUrl: string }>(),
}));
vi.mock("@tanstack/react-query", () => ({
  useQueries: ({ queries }: { queries: unknown[] }) => queries.map(() => ({
    data: 1024,
    isFetchedAfterMount: true,
    isError: false,
  })),
  useQuery: ({ queryKey }: { queryKey: readonly unknown[] }) => {
    const path = queryKey[2] as string;
    const composite = queryKey[0] === "psdComposite";
    return {
      data: composite ? composites.get(path) : sides.get(path),
      isLoading: false,
      isError: readErrors.has(path) || (!composite && layerErrors.has(path)),
      error: readErrors.has(path)
        ? { kind: "unknown", message: "PSD プレビューのファイルサイズ上限は 128 MiB です。" }
        : layerErrors.has(path) ? new Error("レイヤー画像の合計画素数が上限を超えています。") : null,
    };
  },
}));
vi.mock("./MediaDiffView", () => ({
  MediaCompareBody: ({ original, modified }: {
    original: { present: boolean; url: string | null };
    modified: { present: boolean; url: string | null };
  }) => createElement("div", { "data-image-before": original.present ? original.url : "absent",
    "data-image-after": modified.present ? modified.url : "absent" }),
}));

import { useAppStore } from "../../store/app";
import { collectPsdMetadata } from "../browse/psdViewer";
import { PsdDiffView } from "./PsdDiffView";

beforeEach(() => {
  useAppStore.setState({ repoPath: "E:/tmp/sample-repo" });
});

afterEach(() => {
  useAppStore.setState({ repoPath: null });
});

function side(name: string, layers: Array<{ name: string; id?: number }>): PsdDocument {
  return {
    // Fixtures use panel order. ag-psd returns the bottom layer first.
    ...collectPsdMetadata({ width: 1, height: 1, children: layers.slice().reverse() }),
    previewUrl: name,
    compose: () => `${name}-solo`,
    getLayerThumbnail: () => null,
  };
}

it("shows one row for each layer change and solos the corresponding images", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  sides.set("before.psd", side("before", [{ name: "Old title", id: 1 }, { name: "Removed", id: 2 }]));
  sides.set("after.psd", side("after", [{ name: "New title", id: 1 }, { name: "Added", id: 3 }]));
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(PsdDiffView, {
      target: {
        path: "after.psd",
        originalPath: "before.psd",
        modifiedPath: "after.psd",
        originalRef: { kind: "index" },
        modifiedRef: { kind: "workdir" },
      },
    })));
    const rows = [...host.querySelectorAll("li")];
    expect(rows).toHaveLength(3);
    expect(rows[0].textContent).toContain("New title変更");
    expect(rows[1].textContent).toContain("Added追加");
    expect(rows[2].textContent).toContain("Removed削除");
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="New titleをソロ表示"]')!.click());
    expect(host.querySelector('[data-image-before="before-solo"][data-image-after="after-solo"]')).not.toBeNull();
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Addedをソロ表示"]')!.click());
    expect(host.querySelector('[data-image-before="absent"][data-image-after="after-solo"]')).not.toBeNull();
    await act(async () => [...host.querySelectorAll("button")].find((button) => button.textContent === "ソロ解除")!.click());
    expect(host.querySelector('[data-image-before="before"][data-image-after="after"]')).not.toBeNull();
  } finally {
    await act(async () => root.unmount());
    sides.clear();
  }
});


it("shows missing layer IDs only in metadata differences and includes unchanged layers in full mode", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  sides.set("before.psd", side("before", [{ name: "Ink", id: 101 }, { name: "Paper", id: 102 }]));
  sides.set("after.psd", side("after", [{ name: "Ink" }, { name: "Paper", id: 102 }]));
  const host = document.createElement("div");
  const root = createRoot(host);
  const previous = useAppStore.getState().diffContentMode;
  try {
    await act(async () => {
      useAppStore.setState({ diffContentMode: "diff" });
      root.render(createElement(PsdDiffView, {
        target: {
          path: "after.psd", originalPath: "before.psd", modifiedPath: "after.psd",
          originalRef: { kind: "index" }, modifiedRef: { kind: "workdir" },
        },
      }));
    });
    expect(host.querySelectorAll("li")).toHaveLength(0);
    const metadataButton = [...host.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent?.startsWith("メタデータ("));
    expect(metadataButton?.textContent).toBe("メタデータ(1)");
    await act(async () => metadataButton!.click());
    expect(host.querySelectorAll("li")).toHaveLength(1);
    expect(host.textContent).toContain("レイヤーID101なし");
    await act(async () => useAppStore.setState({ diffContentMode: "full" }));
    expect(host.querySelectorAll("li")).toHaveLength(2);
    expect(host.textContent).toContain("Paper変更なし");
  } finally {
    await act(async () => root.unmount());
    useAppStore.setState({ diffContentMode: previous });
    sides.clear();
  }
});


it("compares the saved composite when the worktree PSD exceeds the decoded layer pixel limit", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  layerErrors.add("many-layers.psd");
  composites.set("many-layers.psd", { previewUrl: "saved-composite" });
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(PsdDiffView, {
      target: {
        path: "many-layers.psd", originalPath: "many-layers.psd", modifiedPath: "many-layers.psd",
        originalRef: null, modifiedRef: { kind: "workdir" },
      },
    })));
    const preview = [...host.querySelectorAll("button")].find((button) => button.textContent === "合成画像のみ比較")!;
    await act(async () => preview.click());
    expect(host.querySelector('[data-image-before="absent"][data-image-after="saved-composite"]')).not.toBeNull();
    expect(host.textContent).toContain("レイヤー比較に戻る");
  } finally {
    await act(async () => root.unmount());
    layerErrors.clear();
    composites.clear();
  }
});


it("does not offer a composite retry when the raw PSD cannot be read", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  readErrors.add("too-large.psd");
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(PsdDiffView, {
      target: {
        path: "too-large.psd", originalPath: "too-large.psd", modifiedPath: "too-large.psd",
        originalRef: null, modifiedRef: { kind: "workdir" },
      },
    })));
    expect(host.textContent).toContain("128 MiB");
    expect(host.textContent).not.toContain("合成画像のみ比較");
  } finally {
    await act(async () => root.unmount());
    readErrors.clear();
  }
});
