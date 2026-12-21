import { expect, it } from "vitest";

import { isolatePsdLayer } from "./PsdLayerPanel";
import type { PsdLayerInfo } from "./psdViewer";

function layer(id: string, children: PsdLayerInfo[] = []): PsdLayerInfo {
  return {
    id,
    sourceId: null,
    name: id,
    depth: id.split(".").length - 1,
    group: children.length > 0,
    hidden: false,
    opacity: 1,
    blendMode: "normal",
    left: 0,
    top: 0,
    width: 1,
    height: 1,
    pixels: 1,
    hasMask: false,
    hasRealMask: false,
    hasAdjustment: false,
    adjustmentType: null,
    hasVectorMask: false,
    maskSignature: null,
    pixelHash: null,
    children,
  };
}

it("keeps every ancestor visible while isolating a nested leaf", () => {
  const layers = [layer("root", [layer("root.child", [layer("root.child.leaf")]), layer("root.other")]), layer("sibling")];
  const overrides = isolatePsdLayer(layers, "root.child.leaf");
  expect(overrides).toEqual(new Map([
    ["root.child.leaf", false],
    ["root.child", false],
    ["root.other", true],
    ["root", false],
    ["sibling", true],
  ]));
});
