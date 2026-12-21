import { describe, expect, it, vi } from "vitest";
import type { VirtualItem } from "@tanstack/react-virtual";

import { SwimlaneLayoutEngine } from "../../graph/engine";
import type { GraphNode } from "../../graph/layout";
import { computeOwnLaneDraw, paintGraphCanvas, rowBand, SEAM_OVERLAP_PX } from "./graphDraw";

const node = (id: string, ...parents: string[]): GraphNode => ({ id, parents });
const ownStraights = (row: { segments: { kind: string; fromLane: number; toLane: number }[] }, lane: number) =>
  row.segments.filter((s) => s.kind === "straight" && s.fromLane === lane && s.toLane === lane);

/** paintGraphCanvas は DOM/React に依存せず ctx への副作用のみを持つので、実際の
 * <canvas> や jsdom の Canvas 実装なしに、呼び出しを記録するだけのモック ctx で
 * 検証できる。 */
function makeMockCtx() {
  const calls: { arc: [number, number, number][]; moveTo: [number, number][]; lineTo: [number, number][] } = {
    arc: [],
    moveTo: [],
    lineTo: [],
  };
  const ctx = {
    clearRect: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(),
    setLineDash: vi.fn(),
    stroke: vi.fn(),
    fill: vi.fn(),
    bezierCurveTo: vi.fn(),
    moveTo: vi.fn((x: number, y: number) => calls.moveTo.push([x, y])),
    lineTo: vi.fn((x: number, y: number) => calls.lineTo.push([x, y])),
    arc: vi.fn((x: number, y: number, r: number) => calls.arc.push([x, y, r])),
    lineWidth: 0,
    lineCap: "butt" as CanvasLineCap,
    strokeStyle: "",
    fillStyle: "",
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls, raw: ctx };
}

const vItem = (index: number, start: number, size: number): VirtualItem =>
  ({ index, start, size, key: index, lane: 0, end: start + size }) as unknown as VirtualItem;

describe("engine linear history — where the connecting segment lives", () => {
  it("2-commit linear: newer commit carries the connecting straight; root carries none", () => {
    // [B, A] with B newest, A the root (oldest).
    const layout = new SwimlaneLayoutEngine().compute([node("B", "A"), node("A")]);
    expect(layout.laneCount).toBe(1);

    const [rowB, rowA] = layout.rows;
    expect(rowB.lane).toBe(0);
    expect(rowA.lane).toBe(0);

    // The connecting straight (continuation DOWN into A's lane) exists on B's row.
    expect(ownStraights(rowB, 0)).toHaveLength(1);
    // The root has NO own segment — so the renderer must draw A's incoming (top->center)
    // half itself. This is exactly why A rendered as a lone ◯ before the fix.
    expect(rowA.segments).toHaveLength(0);
  });

  it("3-commit linear: every non-root row carries a straight; root carries none", () => {
    // [C, B, A], A is root.
    const layout = new SwimlaneLayoutEngine().compute([
      node("C", "B"),
      node("B", "A"),
      node("A"),
    ]);
    const [rowC, rowB, rowA] = layout.rows;

    expect(ownStraights(rowC, 0)).toHaveLength(1);
    expect(ownStraights(rowB, 0)).toHaveLength(1);
    expect(rowA.segments).toHaveLength(0);

    // Each newer row emits a segment that reaches DOWN into the next (older) row's lane.
    expect(rowC.segments.some((s) => s.toLane === rowB.lane)).toBe(true);
    expect(rowB.segments.some((s) => s.toLane === rowA.lane)).toBe(true);
  });
});

describe("computeOwnLaneDraw — both endpoints connect to their neighbor", () => {
  const layout2 = new SwimlaneLayoutEngine().compute([node("B", "A"), node("A")]);
  const [rowB, rowA] = layout2.rows;

  it("HEAD/newest (top data row, WIP present) draws BOTH halves", () => {
    // top=true connects up to the WIP dashed line; bottom=true connects down to A.
    expect(computeOwnLaneDraw(rowB, undefined, true, true)).toEqual({ top: true, bottom: true });
  });

  it("HEAD/newest without WIP draws only the bottom half (nothing above it)", () => {
    expect(computeOwnLaneDraw(rowB, undefined, true, false)).toEqual({ top: false, bottom: true });
  });

  it("root/oldest draws ONLY the top half (connects up to its child, no parent below)", () => {
    // Previously root drew nothing → lone circle. Now it draws top->center.
    expect(computeOwnLaneDraw(rowA, rowB, false, true)).toEqual({ top: true, bottom: false });
  });

  it("a non-current branch tip draws only the bottom half (no spurious upward line)", () => {
    // Two independent tips t1,t2 then their shared base. t2 is a tip whose lane is freshly
    // allocated with no child above → its previous row has no segment reaching its lane.
    const layout = new SwimlaneLayoutEngine().compute([
      node("t1", "base"),
      node("t2", "base"),
      node("base"),
    ]);
    const [rowT1, rowT2] = layout.rows;
    const tipRow = rowT2;
    // Confirm this tip genuinely has no incoming edge from the row above on its lane.
    const prev = rowT1;
    expect(computeOwnLaneDraw(tipRow, prev, false, false)).toEqual({ top: false, bottom: true });
  });

  it("a middle commit draws both halves (child above, parent below)", () => {
    const layout = new SwimlaneLayoutEngine().compute([
      node("C", "B"),
      node("B", "A"),
      node("A"),
    ]);
    const [rowC, rowB] = layout.rows;
    expect(computeOwnLaneDraw(rowB, rowC, false, true)).toEqual({ top: true, bottom: true });
  });
});

// バグ#2: fractional --ui-scale (e.g. 0.75) でレーン線に隙間が出ていた件の回帰テスト。
describe("rowBand — seams between adjacent rows never gap, even at fractional row heights", () => {
  it("extends top/bottom by SEAM_OVERLAP_PX without moving the center", () => {
    const band = rowBand(10, 20);
    expect(band.center).toBe(20);
    expect(band.top).toBe(10 - SEAM_OVERLAP_PX);
    expect(band.bottom).toBe(30 + SEAM_OVERLAP_PX);
  });

  it("consecutive rows overlap at the seam for a fractional row height (--ui-scale 0.75)", () => {
    // ROW_HEIGHT_REM (1.6) * 16px base * 0.75 scale = 19.2px — non-integer, the
    // exact case that broke before this fix.
    const rowSize = 1.6 * 16 * 0.75;
    let start = 0;
    for (let i = 0; i < 500; i++) {
      const bandA = rowBand(start, rowSize);
      const nextStart = start + rowSize;
      const bandB = rowBand(nextStart, rowSize);
      // The extended bottom of row i must reach at/past the extended top of row
      // i+1 — i.e. the strokes overlap at the seam instead of leaving a gap, no
      // matter how much floating-point error has accumulated by row i.
      expect(bandA.bottom).toBeGreaterThanOrEqual(bandB.top);
      start = nextStart;
    }
  });

  it("uses the row's own measured size, so a size that drifts slightly from a shared constant still seams correctly", () => {
    // Simulates react-virtual assigning a slightly different actual size (vi.size)
    // than whatever fixed estimate the caller might independently recompute with —
    // this mismatch was the actual root cause of bug #2 (see GraphCanvas.tsx).
    const start = 100;
    const measuredSize = 19.199999999999996; // realistic float drift vs. a 19.2 estimate
    const band = rowBand(start, measuredSize);
    const nextBand = rowBand(start + measuredSize, measuredSize);
    expect(band.bottom).toBeGreaterThanOrEqual(nextBand.top);
  });
});

// スクロール同期再描画（今回の修正）の回帰テスト: paintGraphCanvas は React state を
// 経由しない、呼び出し時点の生の scrollOffset だけを使って描画することを確認する。
describe("paintGraphCanvas — scroll-synchronous painting", () => {
  const layout = new SwimlaneLayoutEngine().compute([node("B", "A"), node("A")]);
  const rowHeight = 20;

  it("clears exactly the given width/height and never touches devicePixelRatio itself (caller's job)", () => {
    const { ctx, raw } = makeMockCtx();
    paintGraphCanvas({
      ctx,
      rows: layout.rows,
      virtualItems: [vItem(0, 0, rowHeight)],
      scrollOffset: 0,
      laneWidthPx: 16,
      width: 123,
      height: 456,
      nodeRadiusPx: 4,
    });
    expect(raw.clearRect).toHaveBeenCalledWith(0, 0, 123, 456);
  });

  it("uses the live scrollOffset passed in, not any cached value — same virtualItems, different offset moves the node", () => {
    const virtualItems = [vItem(0, 0, rowHeight), vItem(1, rowHeight, rowHeight)];

    const atOffset0 = makeMockCtx();
    paintGraphCanvas({
      ctx: atOffset0.ctx,
      rows: layout.rows,
      virtualItems,
      scrollOffset: 0,
      laneWidthPx: 16,
      width: 100,
      height: 200,
      nodeRadiusPx: 4,
    });

    const atOffset5 = makeMockCtx();
    paintGraphCanvas({
      ctx: atOffset5.ctx,
      rows: layout.rows,
      virtualItems,
      scrollOffset: 5,
      laneWidthPx: 16,
      width: 100,
      height: 200,
      nodeRadiusPx: 4,
    });

    // Same set of visible rows (virtualItems unchanged), but painted at a
    // different live scrollOffset — the node's y coordinate must shift by
    // exactly the offset delta. This is exactly the scenario during a fast
    // scroll: virtualItems (React-driven) haven't changed yet, but the raw
    // scrollTop read synchronously from the DOM has.
    expect(atOffset0.calls.arc[0][1] - atOffset5.calls.arc[0][1]).toBe(5);
  });

  it("skips rows fully outside the viewport (rowTop below height, or bottom above 0)", () => {
    const { ctx, calls } = makeMockCtx();
    paintGraphCanvas({
      ctx,
      rows: layout.rows,
      virtualItems: [vItem(0, 0, rowHeight), vItem(1, 1000, rowHeight)],
      scrollOffset: 0,
      laneWidthPx: 16,
      width: 100,
      height: 200,
      nodeRadiusPx: 4,
    });
    // Only the first (in-viewport) row's node should be drawn.
    expect(calls.arc).toHaveLength(1);
  });

  it("WIP node with a headLane draws a dashed connector plus the ring", () => {
    const { ctx, calls, raw } = makeMockCtx();
    paintGraphCanvas({
      ctx,
      rows: layout.rows,
      virtualItems: [vItem(0, 0, rowHeight)],
      scrollOffset: 0,
      laneWidthPx: 16,
      width: 100,
      height: 200,
      nodeRadiusPx: 4,
      wip: { headLane: 0 },
    });
    // Dashed connector line (moveTo/lineTo) then the ring (arc), no fill (ring only).
    expect(calls.moveTo.length).toBeGreaterThanOrEqual(1);
    expect(calls.lineTo.length).toBeGreaterThanOrEqual(1);
    expect(calls.arc).toHaveLength(1);
    expect(raw.fill).not.toHaveBeenCalled();
  });

  it("WIP node without a headLane (headLane: null) skips the connector but still draws the ring", () => {
    const { ctx, calls } = makeMockCtx();
    paintGraphCanvas({
      ctx,
      rows: layout.rows,
      virtualItems: [vItem(0, 0, rowHeight)],
      scrollOffset: 0,
      laneWidthPx: 16,
      width: 100,
      height: 200,
      nodeRadiusPx: 4,
      wip: { headLane: null },
    });
    expect(calls.moveTo).toHaveLength(0);
    expect(calls.lineTo).toHaveLength(0);
    expect(calls.arc).toHaveLength(1);
  });
});
