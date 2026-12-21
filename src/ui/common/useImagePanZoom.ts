import { useCallback, useEffect, useRef, useState, type CSSProperties, type MouseEvent, type PointerEvent, type WheelEvent } from "react";

export interface ImagePanZoomOptions {
  /** Reset the viewport when the displayed image changes. */
  resetKey?: string | number;
  initialScale?: number;
  minScale?: number;
  maxScale?: number;
  /** Optional shared viewport used by paired comparison panes. */
  sharedState?: ImagePanZoomState | null;
  /** Called whenever this pane changes a shared viewport. */
  onSharedStateChange?: (state: ImagePanZoomState) => void;
}

export interface ImagePanZoomState {
  scale: number;
  x: number;
  y: number;
}

interface DragState {
  pointerId: number;
  startX: number;
  startY: number;
  originX: number;
  originY: number;
  moved: boolean;
}

export interface ImagePanZoomHandlers {
  "data-image-zoom": true;
  onWheel: (event: WheelEvent<HTMLElement>) => void;
  onPointerDown: (event: PointerEvent<HTMLElement>) => void;
  onPointerMove: (event: PointerEvent<HTMLElement>) => void;
  onPointerUp: (event: PointerEvent<HTMLElement>) => void;
  onPointerCancel: (event: PointerEvent<HTMLElement>) => void;
  onClickCapture: (event: MouseEvent<HTMLElement>) => void;
}

export interface ImagePanZoomResult {
  scale: number;
  offsetX: number;
  offsetY: number;
  transformStyle: CSSProperties;
  viewportStyle: CSSProperties;
  handlers: ImagePanZoomHandlers;
  reset: () => void;
}

const DEFAULT_MIN_SCALE = 0.25;
const DEFAULT_MAX_SCALE = 8;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function isPanControl(target: EventTarget | null): boolean {
  return target instanceof Element && Boolean(target.closest("button, [role='slider'], [data-image-viewport-control]"));
}

/** Shared pointer-drag and wheel-zoom behavior for image preview surfaces. */
export function useImagePanZoom({
  resetKey,
  initialScale = 1,
  minScale = DEFAULT_MIN_SCALE,
  maxScale = DEFAULT_MAX_SCALE,
  sharedState = null,
  onSharedStateChange,
}: ImagePanZoomOptions = {}): ImagePanZoomResult {
  const limits = useRef({ min: Math.min(minScale, maxScale), max: Math.max(minScale, maxScale) });
  limits.current = { min: Math.min(minScale, maxScale), max: Math.max(minScale, maxScale) };
  const initial = clamp(initialScale, limits.current.min, limits.current.max);
  const stateRef = useRef<ImagePanZoomState>({ scale: initial, x: 0, y: 0 });
  const [, setState] = useState<ImagePanZoomState>(stateRef.current);
  const dragRef = useRef<DragState | null>(null);
  const suppressClickRef = useRef(false);
  const sharedChangeRef = useRef(onSharedStateChange);
  sharedChangeRef.current = onSharedStateChange;
  if (sharedState) stateRef.current = sharedState;

  const update = useCallback((next: ImagePanZoomState) => {
    stateRef.current = next;
    setState(next);
    sharedChangeRef.current?.(next);
  }, []);

  const reset = useCallback(() => {
    update({ scale: initial, x: 0, y: 0 });
  }, [initial, update]);

  useEffect(() => {
    reset();
  }, [resetKey, reset]);

  const onWheel = useCallback((event: WheelEvent<HTMLElement>) => {
    event.preventDefault();
    const current = stateRef.current;
    const factor = Math.exp(-event.deltaY * 0.0015);
    const nextScale = clamp(current.scale * factor, limits.current.min, limits.current.max);
    if (nextScale === current.scale) return;

    const rect = event.currentTarget.getBoundingClientRect();
    const pointerX = event.clientX - (rect.left + rect.width / 2);
    const pointerY = event.clientY - (rect.top + rect.height / 2);
    const ratio = nextScale / current.scale;
    update({
      scale: nextScale,
      // Keep the image point under the cursor fixed while scaling. The existing
      // pan offset scales too; omitting it causes a visible jump after panning.
      x: current.x * ratio - pointerX * (ratio - 1),
      y: current.y * ratio - pointerY * (ratio - 1),
    });
  }, [update]);

  const onPointerDown = useCallback((event: PointerEvent<HTMLElement>) => {
    if (event.button !== 0 || isPanControl(event.target)) return;
    const current = stateRef.current;
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: current.x,
      originY: current.y,
      moved: false,
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  }, []);

  const onPointerMove = useCallback((event: PointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (Math.abs(dx) > 2 || Math.abs(dy) > 2) drag.moved = true;
    if (!drag.moved) return;
    event.preventDefault();
    update({
      ...stateRef.current,
      x: drag.originX + dx,
      y: drag.originY + dy,
    });
  }, [update]);

  const finishPointer = useCallback((event: PointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    suppressClickRef.current = drag.moved;
    dragRef.current = null;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }, []);

  const onClickCapture = useCallback((event: MouseEvent<HTMLElement>) => {
    if (!suppressClickRef.current) return;
    if (isPanControl(event.target)) {
      suppressClickRef.current = false;
      return;
    }
    suppressClickRef.current = false;
    event.preventDefault();
    event.stopPropagation();
  }, []);

  const viewport = sharedState ?? stateRef.current;
  return {
    scale: viewport.scale,
    offsetX: viewport.x,
    offsetY: viewport.y,
    transformStyle: {
      transform: `translate3d(${viewport.x}px, ${viewport.y}px, 0) scale(${viewport.scale})`,
      transformOrigin: "center center",
      willChange: "transform",
    },
    viewportStyle: {
      touchAction: "none",
      cursor: "grab",
      overscrollBehavior: "contain",
      userSelect: "none",
    },
    handlers: {
      "data-image-zoom": true,
      onWheel,
      onPointerDown,
      onPointerMove,
      onPointerUp: finishPointer,
      onPointerCancel: finishPointer,
      onClickCapture,
    },
    reset,
  };
}
