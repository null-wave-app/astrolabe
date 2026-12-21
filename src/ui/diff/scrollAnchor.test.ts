import { describe, expect, it } from "vitest";

import { anchorScrollTop, computeSpacerPlacements, resolveSyncPlan, selectAnchorPaths } from "./scrollAnchor";

describe("resolveSyncPlan", () => {
  it("default (link on, anchor on, spacer off): listeners + anchor, no spacers", () => {
    expect(resolveSyncPlan({ scrollLink: true, anchorSync: true, spacer: false })).toEqual({
      injectSpacers: false,
      attachListeners: true,
      useAnchor: true,
    });
  });

  it("link on, anchor off: listeners but ratio sync (no anchor)", () => {
    expect(resolveSyncPlan({ scrollLink: true, anchorSync: false, spacer: false })).toEqual({
      injectSpacers: false,
      attachListeners: true,
      useAnchor: false,
    });
  });

  it("link off: no listeners and no anchor, regardless of anchorSync", () => {
    expect(resolveSyncPlan({ scrollLink: false, anchorSync: true, spacer: false })).toEqual({
      injectSpacers: false,
      attachListeners: false,
      useAnchor: false,
    });
  });

  it("spacer is independent of link: spacer on + link off injects but does not sync", () => {
    expect(resolveSyncPlan({ scrollLink: false, anchorSync: false, spacer: true })).toEqual({
      injectSpacers: true,
      attachListeners: false,
      useAnchor: false,
    });
  });

  it("all on: inject spacers, listeners, and anchor sync", () => {
    expect(resolveSyncPlan({ scrollLink: true, anchorSync: true, spacer: true })).toEqual({
      injectSpacers: true,
      attachListeners: true,
      useAnchor: true,
    });
  });
});

describe("selectAnchorPaths", () => {
  it("returns the input unchanged when at or under the limit", () => {
    const paths = ["a", "b", "c"];
    expect(selectAnchorPaths(paths, 40)).toEqual(paths);
    expect(selectAnchorPaths(paths, 3)).toEqual(paths);
  });

  it("returns an empty array for an empty input", () => {
    expect(selectAnchorPaths([], 40)).toEqual([]);
  });

  it("thins down to maxAnchors, including first and last", () => {
    const paths = Array.from({ length: 100 }, (_, i) => `p${i}`);
    const picked = selectAnchorPaths(paths, 10);
    expect(picked.length).toBeLessThanOrEqual(10);
    expect(picked[0]).toBe("p0");
    expect(picked[picked.length - 1]).toBe("p99");
  });

  it("returns just the first element when maxAnchors is 1", () => {
    const paths = ["a", "b", "c", "d"];
    expect(selectAnchorPaths(paths, 1)).toEqual(["a"]);
  });

  it("returns an empty array when maxAnchors is 0 or negative", () => {
    expect(selectAnchorPaths(["a", "b"], 0)).toEqual([]);
    expect(selectAnchorPaths(["a", "b"], -5)).toEqual([]);
  });

  it("is deterministic across repeated calls", () => {
    const paths = Array.from({ length: 37 }, (_, i) => `p${i}`);
    expect(selectAnchorPaths(paths, 10)).toEqual(selectAnchorPaths(paths, 10));
  });
});

describe("anchorScrollTop", () => {
  it("returns null when there are no anchors (caller should fall back to ratio sync)", () => {
    expect(anchorScrollTop([], 100)).toBeNull();
  });

  it("extrapolates 1:1 from a single anchor", () => {
    const anchors = [{ from: 100, to: 200 }];
    expect(anchorScrollTop(anchors, 150)).toBe(250); // 50px past the anchor -> +50 on the other side
    expect(anchorScrollTop(anchors, 100)).toBe(200); // exactly at the anchor
    expect(anchorScrollTop(anchors, 50)).toBe(150); // before the anchor, still 1:1
  });

  it("returns the anchor's own 'to' value when scrollTop lands exactly on it", () => {
    const anchors = [
      { from: 0, to: 0 },
      { from: 500, to: 300 },
    ];
    expect(anchorScrollTop(anchors, 500)).toBe(300);
  });

  it("interpolates linearly between two bracketing anchors", () => {
    const anchors = [
      { from: 0, to: 0 },
      { from: 100, to: 200 },
    ];
    // 25% of the way between the anchors on the "from" side ...
    expect(anchorScrollTop(anchors, 25)).toBe(50);
    // ... maps to 25% of the way between them on the "to" side (0 -> 200 span, 25% = 50)
    expect(anchorScrollTop(anchors, 50)).toBe(100);
    expect(anchorScrollTop(anchors, 75)).toBe(150);
  });

  it("picks the correct bracketing pair among 3+ anchors, not just the first/last", () => {
    const anchors = [
      { from: 0, to: 0 },
      { from: 100, to: 100 },
      { from: 200, to: 1000 }, // large gap on the "to" side between anchor 2 and 3
    ];
    // scrollTop 150 is between the 2nd and 3rd anchor (100..200 on "from"),
    // which map to 100..1000 on "to" -> 50% through = 550.
    expect(anchorScrollTop(anchors, 150)).toBe(550);
    // scrollTop 50 is between the 1st and 2nd anchor (0..100 -> 0..100) -> 50% = 50.
    expect(anchorScrollTop(anchors, 50)).toBe(50);
  });

  it("extrapolates 1:1 beyond the first anchor when scrollTop is before it", () => {
    const anchors = [
      { from: 100, to: 300 },
      { from: 200, to: 500 },
    ];
    expect(anchorScrollTop(anchors, 50)).toBe(250); // 50px before first anchor -> -50 on the other side
  });

  it("extrapolates 1:1 beyond the last anchor when scrollTop is after it", () => {
    const anchors = [
      { from: 100, to: 300 },
      { from: 200, to: 500 },
    ];
    expect(anchorScrollTop(anchors, 250)).toBe(550); // 50px past last anchor -> +50 on the other side
  });

  it("sorts unsorted anchor input before bracketing", () => {
    const anchors = [
      { from: 200, to: 1000 },
      { from: 0, to: 0 },
      { from: 100, to: 100 },
    ];
    expect(anchorScrollTop(anchors, 150)).toBe(550);
  });
});

describe("computeSpacerPlacements", () => {
  it("returns no placements for fewer than 2 anchors", () => {
    expect(computeSpacerPlacements([])).toEqual([]);
    expect(computeSpacerPlacements([{ oldTop: 0, newTop: 0 }])).toEqual([]);
  });

  it("returns no placements when both sides have equal interval heights", () => {
    const anchors = [
      { oldTop: 0, newTop: 0 },
      { oldTop: 100, newTop: 100 },
    ];
    expect(computeSpacerPlacements(anchors)).toEqual([]);
  });

  it("places a spacer on the new side when the old interval is taller", () => {
    const anchors = [
      { oldTop: 0, newTop: 0 },
      { oldTop: 140, newTop: 100 },
    ];
    expect(computeSpacerPlacements(anchors)).toEqual([{ side: "new", afterAnchorIndex: 0, height: 40 }]);
  });

  it("places a spacer on the old side when the new interval is taller", () => {
    const anchors = [
      { oldTop: 0, newTop: 0 },
      { oldTop: 100, newTop: 125 },
    ];
    expect(computeSpacerPlacements(anchors)).toEqual([{ side: "old", afterAnchorIndex: 0, height: 25 }]);
  });

  it("ignores differences below minDiff", () => {
    const anchors = [
      { oldTop: 0, newTop: 0 },
      { oldTop: 100.4, newTop: 100 },
    ];
    expect(computeSpacerPlacements(anchors)).toEqual([]);
    const placements = computeSpacerPlacements(anchors, 0.1);
    expect(placements).toHaveLength(1);
    expect(placements[0].side).toBe("new");
    expect(placements[0].afterAnchorIndex).toBe(0);
    expect(placements[0].height).toBeCloseTo(0.4, 5);
  });

  it("computes one placement per interval across multiple anchors", () => {
    const anchors = [
      { oldTop: 0, newTop: 0 }, // interval 0: old 100 vs new 80 -> new gets +20
      { oldTop: 100, newTop: 80 },
      { oldTop: 250, newTop: 260 }, // interval 1: old 150 vs new 180 -> old gets +30
      { oldTop: 400, newTop: 410 }, // interval 2: old 150 vs new 150 -> equal, nothing
    ];
    expect(computeSpacerPlacements(anchors)).toEqual([
      { side: "new", afterAnchorIndex: 0, height: 20 },
      { side: "old", afterAnchorIndex: 1, height: 30 },
    ]);
  });
});
