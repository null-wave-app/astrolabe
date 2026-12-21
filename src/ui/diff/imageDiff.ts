import { tr } from "../../lib/i18n";
/** Pixel/memory budget for image comparison. 4096×4096 is supported; the union canvas is bounded
 * as well, so opposite-shaped large images cannot exceed the same allocation ceiling. */
export const MAX_IMAGE_DIMENSION = 8192;
export const MAX_IMAGE_PIXELS = 4096 * 4096;

export interface ImageDimensions {
  width: number;
  height: number;
}

export interface ImageDiffBounds extends ImageDimensions {
  pixelCount: number;
}

export interface RgbaStripDiffInput {
  before: Uint8ClampedArray;
  after: Uint8ClampedArray;
  width: number;
  top: number;
  height: number;
  beforeDimensions: ImageDimensions;
  afterDimensions: ImageDimensions;
}

export interface RgbaStripDiffResult {
  rgba: Uint8ClampedArray;
  changedPixels: number;
}

/** Validate dimensions without multiplying until each operand is known to be safe. */
export function getImageDiffBounds(
  before: ImageDimensions,
  after: ImageDimensions,
): ImageDiffBounds {
  validateDimensions(before, tr("htmlPreviewView.before"));
  validateDimensions(after, tr("htmlPreviewView.after"));
  const width = Math.max(before.width, after.width);
  const height = Math.max(before.height, after.height);
  if (width > MAX_IMAGE_DIMENSION || height > MAX_IMAGE_DIMENSION) {
    throw new Error(tr("imageDiff.eachSideOfAnImageCan", MAX_IMAGE_DIMENSION.toLocaleString()));
  }
  const pixelCount = width * height;
  if (!Number.isSafeInteger(pixelCount) || pixelCount > MAX_IMAGE_PIXELS) {
    throw new Error(
      tr("imageDiff.diffMapSupportsUpToPixels", MAX_IMAGE_PIXELS.toLocaleString()),
    );
  }
  return { width, height, pixelCount };
}

function validateDimensions(size: ImageDimensions, label: string): void {
  if (!Number.isSafeInteger(size.width) || !Number.isSafeInteger(size.height)) {
    throw new Error(tr("imageDiff.invalidDimensionsForImage", label));
  }
  if (size.width <= 0 || size.height <= 0) {
    throw new Error(tr("imageDiff.theWidthAndHeightOfThe", label));
  }
  if (size.width > MAX_IMAGE_DIMENSION || size.height > MAX_IMAGE_DIMENSION) {
    throw new Error(
      tr("imageDiff.oneSideOfTheImageExceeds", label, MAX_IMAGE_DIMENSION.toLocaleString()),
    );
  }
  const pixels = size.width * size.height;
  if (!Number.isSafeInteger(pixels) || pixels > MAX_IMAGE_PIXELS) {
    throw new Error(
      tr("imageDiff.imageExceedsPixels40964096", label, MAX_IMAGE_PIXELS.toLocaleString()),
    );
  }
}

/**
 * Compare a horizontal strip of browser-decoded RGBA values with exact, zero-tolerance equality.
 * The worker calls this in small row blocks so it never allocates full-size input ImageData copies.
 * The output is opaque black for equal pixels (also when both images lack that coordinate) and
 * opaque red whenever any RGBA channel differs or exactly one side has a pixel there.
 */
export function compareRgbaStrip(input: RgbaStripDiffInput): RgbaStripDiffResult {
  const { before, after, width, top, height, beforeDimensions, afterDimensions } = input;
  if (![width, top, height].every(Number.isSafeInteger) || width <= 0 || top < 0 || height <= 0) {
    throw new Error(tr("imageDiff.theDiffMapProcessingRangeIs"));
  }
  const rgbaLength = width * height * 4;
  if (!Number.isSafeInteger(rgbaLength) || rgbaLength > MAX_IMAGE_PIXELS * 4) {
    throw new Error(tr("imageDiff.temporaryPixelDataForTheDiff"));
  }
  if (before.length !== rgbaLength || after.length !== rgbaLength) {
    throw new Error(tr("imageDiff.imageDataSizeDoesNotMatch"));
  }
  if (top + height > Math.max(beforeDimensions.height, afterDimensions.height)) {
    throw new Error(tr("imageDiff.theDiffMapProcessingRangeExceeds"));
  }

  const rgba = new Uint8ClampedArray(rgbaLength);
  let changedPixels = 0;
  for (let row = 0; row < height; row++) {
    const y = top + row;
    for (let x = 0; x < width; x++) {
      const beforeExists = x < beforeDimensions.width && y < beforeDimensions.height;
      const afterExists = x < afterDimensions.width && y < afterDimensions.height;
      const offset = (row * width + x) * 4;
      const changed = beforeExists !== afterExists ||
        (beforeExists && afterExists && (
          before[offset] !== after[offset] ||
          before[offset + 1] !== after[offset + 1] ||
          before[offset + 2] !== after[offset + 2] ||
          before[offset + 3] !== after[offset + 3]
        ));
      if (changed) {
        rgba[offset] = 255;
        rgba[offset + 3] = 255;
        changedPixels++;
      } else {
        rgba[offset + 3] = 255;
      }
    }
  }
  return { rgba, changedPixels };
}
