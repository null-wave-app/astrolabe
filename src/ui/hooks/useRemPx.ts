import { useMemo } from "react";

/** WebView の倍率は描画時に適用されるため、レイアウトには CSS px を使う。 */
export function useRemPx(rem: number): number {
  return useMemo(() => {
    if (typeof document === "undefined") return rem * 16;
    const size = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
    return rem * (Number.isFinite(size) ? size : 16);
  }, [rem]);
}
