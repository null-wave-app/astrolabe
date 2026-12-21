import { tr } from "../../lib/i18n";
import type { ImagePanZoomResult } from "./useImagePanZoom";

export function ResetViewportButton({ viewport }: { viewport: ImagePanZoomResult }) {
  if (viewport.scale === 1 && viewport.offsetX === 0 && viewport.offsetY === 0) return null;
  return (
    <button
      type="button"
      className="btn btn-xs absolute bottom-2 right-2 z-30 shadow"
      aria-label={tr("resetViewportButton.resetToInitialPosition")}
      title={tr("resetViewportButton.resetZoomAndPosition")}
      onKeyDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation();
        viewport.reset();
      }}
    >
      {tr("resetViewportButton.resetToInitialPosition")}
    </button>
  );
}
