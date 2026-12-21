import { tr } from "../../lib/i18n";
import type { Layer, Psd, PixelData } from "ag-psd";

export const PSD_LIMITS = {
  maxDimension: 16_384,
  maxDocumentPixels: 16_000_000,
  maxLayerPixels: 48_000_000,
} as const;

export interface PsdLayerInfo {
  id: string;
  sourceId: number | null;
  name: string;
  depth: number;
  group: boolean;
  hidden: boolean;
  opacity: number;
  blendMode: string;
  left: number;
  top: number;
  width: number;
  height: number;
  pixels: number;
  hasMask: boolean;
  hasRealMask: boolean;
  hasAdjustment: boolean;
  adjustmentType: string | null;
  hasVectorMask: boolean;
  maskSignature: string | null;
  pixelHash: string | null;
  children: PsdLayerInfo[];
}

export interface PsdMetadata {
  width: number;
  height: number;
  bitsPerChannel: number;
  colorMode: string;
  layers: PsdLayerInfo[];
  layerCount: number;
  aggregateLayerPixels: number;
}

export interface PsdDocument extends PsdMetadata {
  previewUrl: string;
  getLayerThumbnail: (layerId: string) => string | null;
  /** Recompose a preview after read-only visibility overrides are applied. */
  compose: (hiddenOverrides: ReadonlyMap<string, boolean>) => string;
}

export type PsdLayerChangeField =
  | "pixels"
  | "mask"
  | "metadata"
  | "sourceId"
  | "structure"
  | "order";

export interface PsdLayerChange {
  key: string;
  kind: "added" | "removed" | "changed";
  before?: PsdLayerInfo;
  after?: PsdLayerInfo;
  fields: PsdLayerChangeField[];
}

export type PsdLayerComparisonKind = PsdLayerChange["kind"] | "unchanged";

/** Complete layer alignment for a PSD pair, including unchanged rows.
 * `sourceId` is deliberately present only on changed rows so callers can render
 * identity changes without bloating the unchanged/added/removed entries. */
export interface PsdLayerComparison extends Omit<PsdLayerChange, "kind"> {
  kind: PsdLayerComparisonKind;
  sourceId?: { before: number | null; after: number | null };
}

export interface PsdMetadataComparison {
  changed: boolean;
  documentFields: Array<"dimensions" | "bitsPerChannel" | "colorMode" | "layerCount" | "pixelBudget">;
  layerChanges: PsdLayerChange[];
  /** Same matching as layerChanges, but retains unchanged layers for a full table/tree. */
  allLayers: PsdLayerComparison[];
}

export class PsdViewerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PsdViewerError";
  }
}

function positiveInteger(value: number | undefined): number {
  return Number.isFinite(value) && (value as number) > 0 ? Math.floor(value as number) : 0;
}

function layerBounds(layer: Layer): { left: number; top: number; width: number; height: number } {
  const left = Number.isFinite(layer.left) ? (layer.left as number) : 0;
  const top = Number.isFinite(layer.top) ? (layer.top as number) : 0;
  const right = Number.isFinite(layer.right) ? (layer.right as number) : left;
  const bottom = Number.isFinite(layer.bottom) ? (layer.bottom as number) : top;
  return {
    left,
    top,
    width: Math.max(0, right - left),
    height: Math.max(0, bottom - top),
  };
}

function layerInfo(layer: Layer, depth: number, id: string): PsdLayerInfo {
  const bounds = layerBounds(layer);
  const children = (layer.children ?? []).map((child, index) => layerInfo(child, depth + 1, `${id}.${index}`));
  return {
    id,
    sourceId: Number.isFinite(layer.id) ? (layer.id as number) : null,
    name: layer.name || tr("psdViewer.unnamed"),
    depth,
    group: children.length > 0,
    hidden: layer.hidden === true,
    opacity: Number.isFinite(layer.opacity) ? (layer.opacity as number) : 1,
    blendMode: layer.blendMode || "normal",
    ...bounds,
    // Group bounds are not decoded bitmap storage; count only leaf image rectangles
    // toward the aggregate decode budget.
    pixels: children.length > 0 ? 0 : bounds.width * bounds.height,
    hasMask: Boolean(layer.mask),
    hasRealMask: Boolean(layer.realMask),
    hasAdjustment: Boolean(layer.adjustment),
    adjustmentType: typeof layer.adjustment === "object" && layer.adjustment !== null && "type" in layer.adjustment
      ? String((layer.adjustment as { type?: unknown }).type ?? tr("psdLayerPanel.adjustment"))
      : null,
    hasVectorMask: Boolean(layer.vectorMask),
    maskSignature: maskSignature(layer.mask, layer.realMask, layer.vectorMask),
    pixelHash: null,
    children,
  };
}

function maskSignature(mask: Layer["mask"], realMask: Layer["realMask"], vectorMask: Layer["vectorMask"]): string | null {
  if (!mask && !realMask && !vectorMask) return null;
  return JSON.stringify({
    mask: mask ? {
      disabled: mask.disabled ?? false,
      density: mask.userMaskDensity ?? mask.vectorMaskDensity ?? null,
      feather: mask.userMaskFeather ?? mask.vectorMaskFeather ?? null,
      left: mask.left ?? 0,
      top: mask.top ?? 0,
      right: mask.right ?? 0,
      bottom: mask.bottom ?? 0,
    } : null,
    realMask: realMask ? {
      disabled: realMask.disabled ?? false,
      density: realMask.userMaskDensity ?? realMask.vectorMaskDensity ?? null,
      feather: realMask.userMaskFeather ?? realMask.vectorMaskFeather ?? null,
    } : null,
    vector: vectorMask ? {
      disabled: vectorMask.disable ?? false,
      invert: vectorMask.invert ?? false,
      notLink: vectorMask.notLink ?? false,
    } : null,
  });
}

function flattenLayers(layers: PsdLayerInfo[]): PsdLayerInfo[] {
  return layers.flatMap((layer) => [layer, ...flattenLayers(layer.children)]);
}

/** Returns leaf layers in the order used for bottom-to-top canvas drawing. */
export function flattenPsdLayersForDrawing(layers: PsdLayerInfo[]): PsdLayerInfo[] {
  const result: PsdLayerInfo[] = [];
  for (let index = layers.length - 1; index >= 0; index--) {
    const layer = layers[index];
    if (layer.children.length > 0) result.push(...flattenPsdLayersForDrawing(layer.children));
    else result.push(layer);
  }
  return result;
}

const COLOR_MODES: Record<number, string> = {
  0: "Bitmap",
  1: "Grayscale",
  2: "Indexed",
  3: "RGB",
  4: "CMYK",
  7: "Multichannel",
  8: "Duotone",
  9: "Lab",
};

export function colorModeLabel(mode: number | undefined): string {
  return mode == null ? tr("psdViewer.unknown") : COLOR_MODES[mode] ?? `mode ${mode}`;
}

// ag-psd returns siblings in paint order, including the contents of each folder.
// The layer panel lists the frontmost sibling first. Convert exactly once at decode.
function layersTopFirst(layers: Layer[] = []): Layer[] {
  return layers.slice().reverse().map((layer) =>
    layer.children ? { ...layer, children: layersTopFirst(layer.children) } : layer,
  );
}

// Some exporters flatten an opaque canvas color into the saved composite only.
// Infer it only where no visible bitmap contributes, never from the artwork itself.
function savedBackgroundColor(composite: PixelData, layers: Layer[]): string | null {
  const { width, height, data } = composite;
  if (!layers.length || !(data instanceof Uint8ClampedArray || data instanceof Uint8Array)) return null;
  const covered = new Uint8Array(width * height);
  function markCoverage(nodes: Layer[]) {
    for (const layer of nodes) {
      if (layer.hidden || layer.opacity === 0) continue;
      if (layer.children) markCoverage(layer.children);
      const image = layer.imageData;
      if (!image) continue;
      const left = layer.left ?? 0;
      const top = layer.top ?? 0;
      const right = Math.min(width, left + image.width);
      const bottom = Math.min(height, top + image.height);
      for (let y = Math.max(0, top); y < bottom; y++) {
        let alpha = ((y - top) * image.width + Math.max(0, -left)) * 4 + 3;
        for (let x = Math.max(0, left); x < right; x++, alpha += 4) {
          if (image.data[alpha] > 0) covered[y * width + x] = 1;
        }
      }
    }
  }
  markCoverage(layers);
  let color: number | undefined;
  let count = 0;
  for (let i = 0; i < covered.length; i++) {
    const offset = i * 4;
    if (data[offset + 3] !== 255) return null;
    if (covered[i]) continue;
    const rgb = (data[offset] << 16) | (data[offset + 1] << 8) | data[offset + 2];
    if (color !== undefined && rgb !== color) return null;
    color = rgb;
    count++;
  }
  if (color === undefined || count < Math.min(64, covered.length)) return null;
  return "#" + color.toString(16).padStart(6, "0");
}

function validatedCanvasSize(psd: Pick<Psd, "width" | "height">) {
  const width = positiveInteger(psd.width);
  const height = positiveInteger(psd.height);
  if (width === 0 || height === 0) throw new PsdViewerError(tr("psdViewer.couldNotReadThePsdCanvas"));
  if (width > PSD_LIMITS.maxDimension || height > PSD_LIMITS.maxDimension) {
    throw new PsdViewerError(tr("psdViewer.psdDimensionsExceedTheLimitPx", PSD_LIMITS.maxDimension));
  }
  if (width * height > PSD_LIMITS.maxDocumentPixels) {
    throw new PsdViewerError(tr("psdViewer.thePsdCanvasIsTooLarge"));
  }
  return { width, height };
}

/** Collects bounded, read-only layer metadata from a structure-only ag-psd parse. */
export function collectPsdMetadata(psd: Pick<Psd, "width" | "height" | "bitsPerChannel" | "colorMode" | "children">): PsdMetadata {
  return collectOrderedMetadata({ ...psd, children: layersTopFirst(psd.children) });
}

function collectOrderedMetadata(psd: Pick<Psd, "width" | "height" | "bitsPerChannel" | "colorMode" | "children">): PsdMetadata {
  const { width, height } = validatedCanvasSize(psd);
  const layers = (psd.children ?? []).map((layer, index) => layerInfo(layer, 0, String(index)));
  const aggregateLayerPixels = flattenLayers(layers).reduce((sum, layer) => sum + layer.pixels, 0);
  if (aggregateLayerPixels > PSD_LIMITS.maxLayerPixels) {
    throw new PsdViewerError(tr("psdViewer.theTotalPsdLayerImageSize"));
  }

  return {
    width,
    height,
    bitsPerChannel: positiveInteger(psd.bitsPerChannel) || 8,
    colorMode: colorModeLabel(psd.colorMode),
    layers,
    layerCount: flattenLayers(layers).length,
    aggregateLayerPixels,
  };
}

export function getPsdLayerMatchKey(layer: PsdLayerInfo, hierarchicalName?: string): string {
  return layer.sourceId == null
    ? hierarchicalName ? `name:${hierarchicalName}` : `path:${layer.id}`
    : `id:${layer.sourceId}`;
}

interface ComparableLayer {
  layer: PsdLayerInfo;
  index: number;
  nameKey: string;
  stableKey: string | null;
  matchKey: string;
}

function comparableLayers(layers: PsdLayerInfo[]): ComparableLayer[] {
  const result: ComparableLayer[] = [];
  const visit = (nodes: PsdLayerInfo[], parents: string[]) => {
    for (const layer of nodes) {
      const names = [...parents, layer.name];
      const hierarchicalName = JSON.stringify(names);
      result.push({
        layer,
        index: result.length,
        nameKey: `name:${hierarchicalName}`,
        stableKey: layer.sourceId == null ? null : `id:${layer.sourceId}`,
        matchKey: getPsdLayerMatchKey(layer, hierarchicalName),
      });
      visit(layer.children, names);
    }
  };
  visit(layers, []);
  const nameCounts = new Map<string, number>();
  const stableCounts = new Map<string, number>();
  for (const entry of result) {
    nameCounts.set(entry.nameKey, (nameCounts.get(entry.nameKey) ?? 0) + 1);
    if (entry.stableKey) stableCounts.set(entry.stableKey, (stableCounts.get(entry.stableKey) ?? 0) + 1);
  }
  for (const entry of result) {
    // A positional key remains unique for ambiguous siblings or malformed
    // files with duplicate source IDs; never pair either arbitrarily.
    if (nameCounts.get(entry.nameKey) !== 1 || (entry.stableKey && stableCounts.get(entry.stableKey) !== 1)) {
      entry.matchKey = `path:${entry.layer.id}`;
    }
  }
  return result;
}

function uniqueEntryByKey(entries: ComparableLayer[], key: (entry: ComparableLayer) => string | null): Map<string, ComparableLayer> {
  const candidates = new Map<string, ComparableLayer[]>();
  for (const entry of entries) {
    const value = key(entry);
    if (value == null) continue;
    const list = candidates.get(value) ?? [];
    list.push(entry);
    candidates.set(value, list);
  }
  return new Map([...candidates].flatMap(([value, list]) => list.length === 1 ? [[value, list[0]]] : []));
}

function compareLayerEntries(before: ComparableLayer[], after: ComparableLayer[]): Array<{ before?: ComparableLayer; after?: ComparableLayer; key: string }> {
  const matchedBefore = new Set<ComparableLayer>();
  const matchedAfter = new Set<ComparableLayer>();
  const matches: Array<{ before: ComparableLayer; after: ComparableLayer; key: string }> = [];
  const beforeById = uniqueEntryByKey(before, (entry) => entry.stableKey);
  const afterById = uniqueEntryByKey(after, (entry) => entry.stableKey);

  // Prefer stable editor IDs. They continue to match a renamed layer.
  for (const entry of after) {
    if (!entry.stableKey || !afterById.has(entry.stableKey)) continue;
    const previous = beforeById.get(entry.stableKey);
    if (!previous || matchedBefore.has(previous)) continue;
    matchedBefore.add(previous);
    matchedAfter.add(entry);
    matches.push({ before: previous, after: entry, key: entry.stableKey });
  }

  // Files from editors that omit IDs (or regenerate all of them) can still be
  // matched by a unique hierarchical layer name. Duplicate names deliberately
  // remain unmatched instead of pairing an arbitrary sibling.
  const beforeByName = uniqueEntryByKey(before.filter((entry) => !matchedBefore.has(entry)), (entry) => entry.nameKey);
  const afterByName = uniqueEntryByKey(after.filter((entry) => !matchedAfter.has(entry)), (entry) => entry.nameKey);
  for (const entry of after) {
    if (matchedAfter.has(entry)) continue;
    const previous = beforeByName.get(entry.nameKey);
    if (!previous || !afterByName.has(entry.nameKey)) continue;
    matchedBefore.add(previous);
    matchedAfter.add(entry);
    matches.push({ before: previous, after: entry, key: entry.nameKey });
  }

  const matchByAfter = new Map(matches.map((match) => [match.after, match]));
  return [
    // Keep the same visual order as the modified document, followed by
    // removals in the original document's visual order.
    ...after.map((entry) => matchByAfter.get(entry) ?? ({ after: entry, key: entry.matchKey })),
    ...before.filter((entry) => !matchedBefore.has(entry)).map((entry) => ({ before: entry, key: entry.matchKey })),
  ];
}

function layerChangeFields(before: PsdLayerInfo, after: PsdLayerInfo, beforeIndex: number, afterIndex: number): PsdLayerChangeField[] {
  const fields: PsdLayerChangeField[] = [];
  if (
    before.pixelHash !== null && after.pixelHash !== null && before.pixelHash !== after.pixelHash
    || before.left !== after.left || before.top !== after.top
    || before.width !== after.width || before.height !== after.height
    || before.pixels !== after.pixels
  ) fields.push("pixels");
  if (before.maskSignature !== after.maskSignature) fields.push("mask");
  if (
    before.name !== after.name || before.hidden !== after.hidden || before.opacity !== after.opacity
    || before.blendMode !== after.blendMode || before.hasAdjustment !== after.hasAdjustment
    || before.adjustmentType !== after.adjustmentType || before.hasVectorMask !== after.hasVectorMask
  ) fields.push("metadata");
  if (before.sourceId !== after.sourceId) fields.push("sourceId");
  if (before.depth !== after.depth || before.group !== after.group || before.children.length !== after.children.length) {
    fields.push("structure");
  }
  if (beforeIndex !== afterIndex) fields.push("order");
  return fields;
}

export function comparePsdMetadata(original: PsdMetadata | null, modified: PsdMetadata | null): PsdMetadataComparison {
  const documentFields: PsdMetadataComparison["documentFields"] = [];
  if (!original || !modified) {
    if (original !== modified) documentFields.push("dimensions", "layerCount", "pixelBudget");
  } else {
    if (original.width !== modified.width || original.height !== modified.height) documentFields.push("dimensions");
    if (original.bitsPerChannel !== modified.bitsPerChannel) documentFields.push("bitsPerChannel");
    if (original.colorMode !== modified.colorMode) documentFields.push("colorMode");
    if (original.layerCount !== modified.layerCount) documentFields.push("layerCount");
    if (original.aggregateLayerPixels !== modified.aggregateLayerPixels) documentFields.push("pixelBudget");
  }
  const before = comparableLayers(original?.layers ?? []);
  const after = comparableLayers(modified?.layers ?? []);
  const compared = compareLayerEntries(before, after);
  // Use the order among matched layers so inserts and deletions do not flag
  // later rows as moved merely because an absolute index shifted.
  const matched = compared.filter((entry): entry is { before: ComparableLayer; after: ComparableLayer; key: string } => Boolean(entry.before && entry.after));
  const beforeCommonOrder = new Map(matched
    .slice()
    .sort((left, right) => left.before.index - right.before.index)
    .map((entry, index) => [entry.key, index] as const));
  const afterCommonOrder = new Map(matched
    .slice()
    .sort((left, right) => left.after.index - right.after.index)
    .map((entry, index) => [entry.key, index] as const));
  const layerChanges: PsdLayerChange[] = [];
  const allLayers: PsdLayerComparison[] = [];
  const usedChangeKeys = new Set<string>();
  const uniqueChangeKey = (key: string, kind: "added" | "removed" | "changed", layer: PsdLayerInfo): string => {
    if (!usedChangeKeys.has(key)) {
      usedChangeKeys.add(key);
      return key;
    }
    const prefix = `${kind}:${key}:${layer.id}`;
    let candidate = prefix;
    let suffix = 2;
    while (usedChangeKeys.has(candidate)) candidate = `${prefix}:${suffix++}`;
    usedChangeKeys.add(candidate);
    return candidate;
  };
  for (const entry of compared) {
    const { before: previous, after: layer, key } = entry;
    if (!layer) {
      const beforeLayer = previous!.layer;
      const rowKey = uniqueChangeKey(key, "removed", beforeLayer);
      const row: PsdLayerChange = { key: rowKey, kind: "removed", before: beforeLayer, fields: [] };
      allLayers.push(row);
      layerChanges.push(row);
      continue;
    }
    if (!previous) {
      const rowKey = uniqueChangeKey(key, "added", layer.layer);
      const row: PsdLayerChange = { key: rowKey, kind: "added", after: layer.layer, fields: [] };
      allLayers.push(row);
      layerChanges.push(row);
      continue;
    }
    const fields = layerChangeFields(
      previous.layer,
      layer.layer,
      beforeCommonOrder.get(key) ?? -1,
      afterCommonOrder.get(key) ?? -1,
    );
    const kind = fields.length > 0 ? "changed" : "unchanged";
    const rowKey = uniqueChangeKey(key, kind === "unchanged" ? "changed" : kind, layer.layer);
    const row: PsdLayerComparison = {
      key: rowKey,
      kind,
      before: previous.layer,
      after: layer.layer,
      fields,
      ...(kind === "changed"
        ? { sourceId: { before: previous.layer.sourceId, after: layer.layer.sourceId } }
        : {}),
    };
    allLayers.push(row);
    if (kind === "changed") {
      layerChanges.push({ key: row.key, kind: "changed", before: row.before, after: row.after, fields: row.fields });
    }
  }
  return {
    changed: documentFields.length > 0 || layerChanges.length > 0,
    documentFields,
    layerChanges,
    allLayers,
  };
}

function pixelDataToBytes(pixelData: PixelData): Uint8ClampedArray {
  const expected = pixelData.width * pixelData.height * 4;
  if (pixelData.width <= 0 || pixelData.height <= 0 || pixelData.data.length < expected) {
    throw new PsdViewerError(tr("psdViewer.psdImageDataIsInvalid"));
  }
  const bytes = new Uint8ClampedArray(expected);
  if (pixelData.data instanceof Uint8ClampedArray || pixelData.data instanceof Uint8Array) {
    bytes.set(pixelData.data.subarray(0, expected));
  } else {
    const values = pixelData.data as Float32Array | Uint16Array;
    const scale = values instanceof Uint16Array ? 1 / 257 : 255;
    for (let i = 0; i < expected; i++) bytes[i] = Math.max(0, Math.min(255, Math.round(values[i] * scale)));
  }
  return bytes;
}

function renderLayerThumbnail(image: PixelData): string | null {
  const { width, height, data } = image;
  if (width <= 0 || height <= 0 || data.length < width * height * 4) return null;
  const scale = Math.min(1, 48 / Math.max(width, height));
  const previewWidth = Math.max(1, Math.round(width * scale));
  const previewHeight = Math.max(1, Math.round(height * scale));
  const preview = new Uint8ClampedArray(previewWidth * previewHeight * 4);
  const channelScale = data instanceof Uint16Array ? 1 / 257 : data instanceof Float32Array ? 255 : 1;

  // Sample into the small output directly, without copying the entire layer to a canvas.
  for (let y = 0; y < previewHeight; y++) {
    const sourceY = Math.floor((y + 0.5) * height / previewHeight);
    for (let x = 0; x < previewWidth; x++) {
      const sourceX = Math.floor((x + 0.5) * width / previewWidth);
      const source = (sourceY * width + sourceX) * 4;
      const destination = (y * previewWidth + x) * 4;
      for (let channel = 0; channel < 4; channel++) {
        preview[destination + channel] = data[source + channel] * channelScale;
      }
    }
  }

  const canvas = document.createElement("canvas");
  canvas.width = previewWidth;
  canvas.height = previewHeight;
  const context = canvas.getContext("2d");
  if (!context) return null;
  context.putImageData(new ImageData(preview, previewWidth, previewHeight), 0, 0);
  return canvas.toDataURL("image/png");
}

function pixelDataHash(pixelData: PixelData): string {
  const bytes = new Uint8Array(pixelData.data.buffer, pixelData.data.byteOffset, pixelData.data.byteLength);
  let hash = 0x811c9dc5;
  for (const byte of bytes) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function pixelDataToCanvas(pixelData: PixelData): HTMLCanvasElement {
  if (typeof document === "undefined") throw new PsdViewerError(tr("psdViewer.thisEnvironmentCannotDisplayPsdImages"));
  const bytes = pixelDataToBytes(pixelData);
  const canvas = document.createElement("canvas");
  canvas.width = pixelData.width;
  canvas.height = pixelData.height;
  const context = canvas.getContext("2d");
  if (!context) throw new PsdViewerError(tr("psdViewer.couldNotCreateThePsdImage"));
  context.putImageData(new ImageData(bytes, pixelData.width, pixelData.height), 0, 0);
  return canvas;
}

/**
 * Prepare ag-psd's decoded pixels for @visant/psd-engine.  The engine consumes
 * canvases (rather than ag-psd's `useImageData` representation), and using the
 * same conversion for layer and mask pixels keeps the normal preview and its
 * visibility toggles on one compositor path.
 */
function attachComposeCanvases(layer: Layer): void {
  if (layer.imageData && layer.imageData.width > 0 && layer.imageData.height > 0) {
    layer.canvas = pixelDataToCanvas(layer.imageData);
  }

  // ag-psd can expose the rendered user mask as `realMask` when the ordinary
  // mask record is absent.  The compositor has one raster-mask input, so use
  // that rendered mask without changing the metadata shown to the user.
  const rawMask = layer.mask ?? layer.realMask;
  if (rawMask) layer.mask = { ...rawMask };
  const mask = layer.mask;
  // Density controls how much the mask hides, including outside its bounds.
  // ag-psd normalizes the stored byte to 0..1. Zero density reveals everything.
  const density = mask?.userMaskDensity ?? mask?.vectorMaskDensity ?? 1;
  const scale = Number.isFinite(density) ? Math.max(0, Math.min(1, density)) : 1;
  const maskValue = (value: number) => Math.round(255 - (255 - value) * scale);
  if (mask && scale < 1) mask.defaultColor = maskValue(mask.defaultColor ?? 255);
  if (mask?.imageData && mask.imageData.width > 0 && mask.imageData.height > 0) {
    const canvas = pixelDataToCanvas(mask.imageData);
    if (scale < 1) {
      const context = canvas.getContext("2d");
      if (context) {
        const image = context.getImageData(0, 0, canvas.width, canvas.height);
        for (let index = 0; index < image.data.length; index += 4) {
          image.data[index] = maskValue(image.data[index]);
          image.data[index + 1] = image.data[index];
          image.data[index + 2] = image.data[index];
        }
        context.putImageData(image, 0, 0);
      }
    }
    mask.canvas = canvas;
  } else if (mask && !mask.disabled && (mask.defaultColor ?? 255) !== 255) {
    // A mask channel may be omitted when it is a uniform default.  A one-pixel
    // canvas plus the default value lets the compositor apply that uniform
    // alpha to the complete layer bounds (not just silently ignore the mask).
    const value = Math.max(0, Math.min(255, mask.defaultColor ?? 255));
    mask.canvas = pixelDataToCanvas({
      width: 1,
      height: 1,
      data: new Uint8ClampedArray([value, value, value, 255]),
    });
  }

  for (const child of layer.children ?? []) attachComposeCanvases(child);
}

function reverseLayerTree(layers: Layer[] = []): Layer[] {
  return layers.slice().reverse().map((layer) => ({
    ...layer,
    children: layer.children ? reverseLayerTree(layer.children) : undefined,
  }));
}

function pairComposeLayerIds(
  composeLayers: Layer[],
  metadataLayers: PsdLayerInfo[],
  output: Map<Layer, string>,
): void {
  for (let index = 0; index < composeLayers.length; index++) {
    // Metadata is top-first, while the compositor consumes ag-psd's original
    // bottom-first order.  Reverse at every nesting level exactly once.
    const info = metadataLayers[metadataLayers.length - 1 - index];
    if (!info) continue;
    const layer = composeLayers[index];
    output.set(layer, info.id);
    pairComposeLayerIds(layer.children ?? [], info.children, output);
  }
}

/** Preview the saved composite without decoding any layer images. */
export async function parsePsdComposite(buffer: ArrayBuffer): Promise<Pick<PsdDocument, "width" | "height" | "previewUrl">> {
  const header = new DataView(buffer);
  if (header.byteLength < 26 || header.getUint32(0) !== 0x38425053) {
    throw new PsdViewerError(tr("psdViewer.couldNotReadPsdHeader"));
  }
  const size = validatedCanvasSize({ width: header.getUint32(18), height: header.getUint32(14) });
  const { readPsd } = await import("ag-psd");
  const decoded = readPsd(buffer, {
    useImageData: true,
    skipLayerImageData: true,
    skipThumbnail: true,
    skipLinkedFilesData: true,
    totalMemoryLimit: 128 * 1024 * 1024,
  });
  if (!decoded.imageData) throw new PsdViewerError(tr("psdViewer.thisPsdHasNoDisplayableComposite"));
  return { ...size, previewUrl: pixelDataToCanvas(decoded.imageData).toDataURL("image/png") };
}

/**
 * Reads the structure first with image decoding disabled, validates budgets, then decodes only
 * after the metadata has passed. The dynamic import keeps ag-psd out of the initial app chunk.
 */
export async function parsePsdBuffer(buffer: ArrayBuffer): Promise<PsdDocument> {
  const [{ getCompositeImageData, getLayerImageData, readPsd }, { composePsd }, { createBrowserAdapter }] = await Promise.all([
    import("ag-psd"),
    import("@visant/psd-engine"),
    import("@visant/psd-engine/adapters/browser"),
  ]);
  const metadataPsd = readPsd(buffer, {
    skipLayerImageData: true,
    skipCompositeImageData: true,
    skipThumbnail: true,
    skipLinkedFilesData: true,
    totalMemoryLimit: 128 * 1024 * 1024,
  });
  collectPsdMetadata(metadataPsd);
  const decoded = readPsd(buffer, {
    useImageData: true,
    skipThumbnail: true,
    skipLinkedFilesData: true,
    totalMemoryLimit: 256 * 1024 * 1024,
  });
  const composite = decoded.imageData ?? getCompositeImageData(decoded);
  if (!composite) throw new PsdViewerError(tr("psdViewer.couldNotCreateThePsdComposite"));
  const layerPixels = new Map<string, PixelData>();
  const withPixelHashes = (info: PsdLayerInfo, layer: Layer): PsdLayerInfo => {
    const imageData = layer.imageData ?? getLayerImageData(layer);
    if (imageData && !info.group && !info.hasAdjustment) layerPixels.set(info.id, imageData);
    return {
      ...info,
      pixelHash: imageData ? pixelDataHash(imageData) : null,
      children: (layer.children ?? []).map((child, index) => withPixelHashes(childInfo(info, index), child)),
    };
  };
  const childInfo = (info: PsdLayerInfo, index: number): PsdLayerInfo => info.children[index];
  const rootLayers = layersTopFirst(decoded.children);
  const metadata = collectOrderedMetadata({ ...decoded, children: rootLayers });
  const backgroundColor = savedBackgroundColor(composite, rootLayers);
  const pixelMetadata: PsdMetadata = {
    ...metadata,
    layers: rootLayers.map((layer, index) => withPixelHashes(metadata.layers[index], layer)),
  };
  // Keep the compositing order from ag-psd (bottom to top) for the engine, but
  // retain the top-first tree above for the layer panel and metadata matching.
  // This also deliberately avoids using the saved composite as the normal
  // preview: some PSD exporters bake opaque speckles/effects into that image
  // even when their source layers are transparent.
  const composeLayers = reverseLayerTree(rootLayers);
  for (const layer of composeLayers) attachComposeCanvases(layer);
  const composeLayerIds = new Map<Layer, string>();
  pairComposeLayerIds(composeLayers, pixelMetadata.layers, composeLayerIds);
  const composeDocument = { ...decoded, children: composeLayers };
  const { createCanvas } = createBrowserAdapter();

  const backgroundId = "canvas-background";
  if (backgroundColor) {
    const background = layerInfo({
      name: tr("psdViewer.backgroundEstimatedFromComposite"),
      left: 0, top: 0, right: decoded.width, bottom: decoded.height,
    }, 0, backgroundId);
    background.pixelHash = backgroundColor;
    // A solid fill needs no full-resolution bitmap or extra decode budget.
    background.pixels = 0;
    pixelMetadata.layers.push(background);
    const rgb = Number.parseInt(backgroundColor.slice(1), 16);
    layerPixels.set(background.id, {
      width: 1, height: 1,
      data: new Uint8ClampedArray([rgb >> 16, (rgb >> 8) & 255, rgb & 255, 255]),
    });
  }

  const compose = (hiddenOverrides: ReadonlyMap<string, boolean>): string => {
    const changed: Array<{ layer: Layer; hidden: boolean | undefined }> = [];
    const applyOverrides = (layers: Layer[]) => {
      for (const layer of layers) {
        const id = composeLayerIds.get(layer);
        if (id && hiddenOverrides.has(id)) {
          changed.push({ layer, hidden: layer.hidden });
          layer.hidden = hiddenOverrides.get(id) === true;
        }
        applyOverrides(layer.children ?? []);
      }
    };
    applyOverrides(composeLayers);
    try {
      const rendered = composePsd(composeDocument, createCanvas) as HTMLCanvasElement;
      if (!backgroundColor || hiddenOverrides.get(backgroundId)) return rendered.toDataURL("image/png");
      const canvas = createCanvas(decoded.width, decoded.height);
      const context = canvas.getContext("2d");
      if (!context) throw new PsdViewerError(tr("psdViewer.couldNotCreateThePsdImage"));
      context.fillStyle = backgroundColor;
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(rendered, 0, 0);
      return canvas.toDataURL("image/png");
    } catch (error) {
      if (error instanceof PsdViewerError) throw error;
      throw new PsdViewerError(error instanceof Error ? error.message : tr("psdViewer.couldNotRecompositeThePsd"));
    } finally {
      for (const entry of changed) entry.layer.hidden = entry.hidden;
    }
  };

  const recomposedPreview = (decoded.children?.length ?? 0) > 0
    ? compose(new Map())
    : pixelDataToCanvas(composite).toDataURL("image/png");

  const thumbnails = new Map<string, string>();
  const getLayerThumbnail = (layerId: string): string | null => {
    const cached = thumbnails.get(layerId);
    if (cached) return cached;
    const image = layerPixels.get(layerId);
    if (!image) return null;
    const thumbnail = renderLayerThumbnail(image);
    if (thumbnail) {
      // Limit the cache per document. The React panel requests thumbnails on demand.
      const oldest = thumbnails.keys().next().value;
      if (thumbnails.size >= 256 && oldest !== undefined) thumbnails.delete(oldest);
      thumbnails.set(layerId, thumbnail);
    }
    return thumbnail;
  };

  return {
    ...pixelMetadata,
    previewUrl: recomposedPreview,
    getLayerThumbnail,
    compose,
  };
}
