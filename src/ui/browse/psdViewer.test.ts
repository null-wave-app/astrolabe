import { describe, expect, it } from "vitest";

import {
  collectPsdMetadata,
  comparePsdMetadata,
  flattenPsdLayersForDrawing,
  PSD_LIMITS,
  PsdViewerError,
} from "./psdViewer";
import type { Psd } from "ag-psd";

function psd(value: Partial<Psd>): Psd {
  return value as Psd;
}

describe("PSD metadata bounds", () => {
  it("collects nested layer visibility, blend, masks, and adjustment metadata", () => {
    const metadata = collectPsdMetadata(psd({
      width: 100,
      height: 80,
      bitsPerChannel: 8,
      colorMode: 3,
      children: [{
        name: "Group",
        left: 0,
        top: 0,
        right: 100,
        bottom: 80,
        children: [{
          name: "Levels",
          hidden: true,
          blendMode: "multiply",
          left: 2,
          top: 3,
          right: 42,
          bottom: 33,
          adjustment: { type: "levels" },
          mask: {},
        }],
      }],
    }));
    expect(metadata.colorMode).toBe("RGB");
    expect(metadata.layerCount).toBe(2);
    expect(metadata.layers[0].id).toBe("0");
    expect(metadata.layers[0].children[0]).toMatchObject({
      id: "0.0",
      hidden: true,
      blendMode: "multiply",
      hasMask: true,
      hasAdjustment: true,
      adjustmentType: "levels",
      pixels: 1_200,
    });
    expect(flattenPsdLayersForDrawing(metadata.layers).map((layer) => layer.name)).toEqual(["Levels"]);
  });

  it("puts a Photoshop Background record under the other layers in the UI and composite", () => {
    const metadata = collectPsdMetadata(psd({
      width: 50,
      height: 50,
      children: [
        { name: "背景", nameSource: "bgnd", id: 1 },
        { name: "L1", id: 2 },
        { name: "L2", id: 3 },
      ],
    }));
    expect(metadata.layers.map((layer) => layer.name)).toEqual(["L2", "L1", "背景"]);
    expect(flattenPsdLayersForDrawing(metadata.layers).map((layer) => layer.name)).toEqual(["背景", "L1", "L2"]);
  });

  it("rejects documents and aggregate layers over bounded budgets before decode", () => {
    expect(() => collectPsdMetadata(psd({
      width: PSD_LIMITS.maxDimension + 1,
      height: 1,
      children: [],
    }))).toThrow(PsdViewerError);
    expect(() => collectPsdMetadata(psd({
      width: 4_000,
      height: 4_000,
      children: Array.from({ length: 4 }, (_, index) => ({
        name: String(index),
        left: 0,
        top: 0,
        right: 4_000,
        bottom: 4_000,
      })),
    }))).toThrow("レイヤー画像合計");
  });

  it("reports changed, added, and removed layers with metadata and structure signals", () => {
    const original = collectPsdMetadata(psd({
      width: 20,
      height: 20,
      bitsPerChannel: 8,
      colorMode: 3,
      children: [
        { name: "C", id: 9, left: 0, top: 0, right: 5, bottom: 5 },
        { name: "A", id: 7, left: 0, top: 0, right: 10, bottom: 10 },
      ],
    }));
    const modified = collectPsdMetadata(psd({
      width: 30,
      height: 20,
      bitsPerChannel: 8,
      colorMode: 3,
      children: [
        { name: "C", id: 9, left: 0, top: 0, right: 5, bottom: 5 },
        { name: "B", id: 8, left: 0, top: 0, right: 5, bottom: 5 },
        { name: "A renamed", id: 7, hidden: true, left: 0, top: 0, right: 12, bottom: 10 },
      ],
    }));
    const comparison = comparePsdMetadata(original, modified);
    expect(comparison).toMatchObject({
      changed: true,
      documentFields: ["dimensions", "layerCount", "pixelBudget"],
    });
    expect(comparison.layerChanges).toMatchObject([
      { key: "id:7", kind: "changed", before: { name: "A" }, after: { name: "A renamed" } },
      { key: "id:8", kind: "added", after: { name: "B" } },
    ]);
    expect(comparison.allLayers).toMatchObject([
      { key: "id:7", kind: "changed", fields: expect.arrayContaining(["metadata", "pixels"]), sourceId: { before: 7, after: 7 } },
      { key: "id:8", kind: "added" },
      { key: "id:9", kind: "unchanged", fields: [] },
    ]);
  });

  it("marks source ID churn as a metadata-only change and exposes before/after IDs", () => {
    const original = collectPsdMetadata(psd({
      width: 20,
      height: 20,
      children: [{ name: "Artwork", id: 7, left: 0, top: 0, right: 10, bottom: 10 }],
    }));
    const modified = collectPsdMetadata(psd({
      width: 20,
      height: 20,
      children: [{ name: "Artwork", id: 8, left: 0, top: 0, right: 10, bottom: 10 }],
    }));
    const comparison = comparePsdMetadata(original, modified);
    expect(comparison.layerChanges).toMatchObject([
      { kind: "changed", fields: ["sourceId"] },
    ]);
    expect(comparison.allLayers).toMatchObject([
      { kind: "changed", fields: ["sourceId"], sourceId: { before: 7, after: 8 } },
    ]);
  });

  it("matches unique hierarchical names when an editor omits or regenerates layer IDs", () => {
    const original = collectPsdMetadata(psd({
      width: 20,
      height: 20,
      bitsPerChannel: 8,
      colorMode: 3,
      children: [{
        name: "Artwork",
        children: [{ name: "Paint", left: 0, top: 0, right: 10, bottom: 10 }],
      }],
    }));
    const modified = collectPsdMetadata(psd({
      width: 20,
      height: 20,
      bitsPerChannel: 8,
      colorMode: 3,
      // Inserting a root layer changes every generated path ID, but the
      // unique hierarchical name still identifies Artwork/Paint.
      children: [
        { name: "Artwork", children: [{ name: "Paint", left: 0, top: 0, right: 10, bottom: 10 }] },
        { name: "Inserted", left: 0, top: 0, right: 4, bottom: 4 },
      ],
    }));
    const comparison = comparePsdMetadata(original, modified);
    expect(comparison.layerChanges).toMatchObject([
      { key: 'name:["Inserted"]', kind: "added", after: { name: "Inserted" } },
    ]);
    expect(comparison.layerChanges).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "removed", before: { name: "Artwork" } }),
      expect.objectContaining({ kind: "changed", before: { name: "Artwork" } }),
    ]));
  });
});
