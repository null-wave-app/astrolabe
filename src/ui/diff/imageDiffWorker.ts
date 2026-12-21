import { tr } from "../../lib/i18n";
/// <reference lib="webworker" />

import { compareRgbaStrip, getImageDiffBounds } from "./imageDiff";

interface ImageDiffRequest {
  beforeUrl: string;
  afterUrl: string;
}

const TILE_ROWS = 128;

self.onmessage = async (event: MessageEvent<ImageDiffRequest>) => {
  let before: ImageBitmap | undefined;
  let after: ImageBitmap | undefined;
  try {
    const [beforeResponse, afterResponse] = await Promise.all([
      fetch(event.data.beforeUrl),
      fetch(event.data.afterUrl),
    ]);
    if (!beforeResponse.ok || !afterResponse.ok) {
      throw new Error(tr("imageDiffWorker.couldNotLoadImageDataReopen"));
    }
    const [beforeBlob, afterBlob] = await Promise.all([beforeResponse.blob(), afterResponse.blob()]);
    before = await createImageBitmap(beforeBlob);
    // Reject an oversized first side before asking the browser to decode the second bitmap.
    getImageDiffBounds(before, { width: 1, height: 1 });
    after = await createImageBitmap(afterBlob);
    const bounds = getImageDiffBounds(before, after);
    const beforeCanvas = new OffscreenCanvas(bounds.width, Math.min(TILE_ROWS, bounds.height));
    const afterCanvas = new OffscreenCanvas(bounds.width, Math.min(TILE_ROWS, bounds.height));
    const tileCanvas = new OffscreenCanvas(bounds.width, Math.min(TILE_ROWS, bounds.height));
    const beforeContext = beforeCanvas.getContext("2d", { willReadFrequently: true });
    const afterContext = afterCanvas.getContext("2d", { willReadFrequently: true });
    const tileContext = tileCanvas.getContext("2d");
    const resultCanvas = new OffscreenCanvas(bounds.width, bounds.height);
    const resultContext = resultCanvas.getContext("2d");
    if (!beforeContext || !afterContext || !tileContext || !resultContext) {
      throw new Error(tr("imageDiffWorker.cannotCreateADiffMapBecause"));
    }
    beforeContext.imageSmoothingEnabled = false;
    afterContext.imageSmoothingEnabled = false;
    tileContext.imageSmoothingEnabled = false;
    resultContext.imageSmoothingEnabled = false;

    let changedPixels = 0;
    for (let top = 0; top < bounds.height; top += TILE_ROWS) {
      const rows = Math.min(TILE_ROWS, bounds.height - top);
      beforeContext.clearRect(0, 0, bounds.width, TILE_ROWS);
      afterContext.clearRect(0, 0, bounds.width, TILE_ROWS);
      beforeContext.drawImage(before, 0, -top);
      afterContext.drawImage(after, 0, -top);
      const beforePixels = beforeContext.getImageData(0, 0, bounds.width, rows).data;
      const afterPixels = afterContext.getImageData(0, 0, bounds.width, rows).data;
      const strip = compareRgbaStrip({
        before: beforePixels,
        after: afterPixels,
        width: bounds.width,
        top,
        height: rows,
        beforeDimensions: before,
        afterDimensions: after,
      });
      changedPixels += strip.changedPixels;
      tileContext.clearRect(0, 0, bounds.width, TILE_ROWS);
      const output = tileContext.createImageData(bounds.width, rows);
      output.data.set(strip.rgba);
      tileContext.putImageData(output, 0, 0);
      resultContext.drawImage(tileCanvas, 0, 0, bounds.width, rows, 0, top, bounds.width, rows);
    }

    const png = await resultCanvas.convertToBlob({ type: "image/png" });
    self.postMessage({
      type: "done",
      blob: png,
      width: bounds.width,
      height: bounds.height,
      changedPixels,
    });
  } catch (error) {
    self.postMessage({
      type: "error",
      message: error instanceof Error ? error.message : tr("imageDiffMap.couldNotCreateDiffMap"),
    });
  } finally {
    before?.close();
    after?.close();
  }
};
