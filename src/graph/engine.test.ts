import { describe, expect, it } from "vitest";
import type { EdgeSegment, GraphNode, GraphRow } from "./layout";
import { SwimlaneLayoutEngine } from "./engine";

const node = (id: string, ...parents: string[]): GraphNode => ({ id, parents });

const straights = (row: GraphRow): EdgeSegment[] =>
  row.segments.filter((s) => s.kind === "straight");

const segmentsForLane = (row: GraphRow, lane: number): EdgeSegment[] =>
  row.segments.filter((s) => s.fromLane === lane || s.toLane === lane);

describe("SwimlaneLayoutEngine", () => {
  it("lays out a linear history in a single lane with straight segments only", () => {
    const nodes = [node("C", "B"), node("B", "A"), node("A")];
    const layout = new SwimlaneLayoutEngine().compute(nodes);

    expect(layout.laneCount).toBe(1);
    expect(layout.rows).toHaveLength(3);

    // C and B continue via a single straight segment on their own lane.
    expect(layout.rows[0].lane).toBe(0);
    expect(layout.rows[1].lane).toBe(0);
    expect(layout.rows[2].lane).toBe(0);

    expect(straights(layout.rows[0])).toHaveLength(1);
    expect(straights(layout.rows[1])).toHaveLength(1);
    // A is a root: no continuation, no segments at all.
    expect(layout.rows[2].segments).toHaveLength(0);

    for (const row of layout.rows) {
      for (const seg of row.segments) {
        expect(seg.kind).toBe("straight");
        expect(seg.fromLane).toBe(seg.toLane);
      }
    }
  });

  it("handles a branch that diverges then merges back", () => {
    // M merges A and B; both A and B trace back to the same root.
    const nodes = [
      node("M", "A", "B"),
      node("A", "root"),
      node("B", "root"),
      node("root"),
    ];
    const layout = new SwimlaneLayoutEngine().compute(nodes);

    expect(layout.laneCount).toBe(2);

    const rowM = layout.rows[0];
    const mergeSegs = rowM.segments.filter((s) => s.kind === "merge");
    expect(mergeSegs).toHaveLength(1);
    expect(mergeSegs[0].fromLane).toBe(rowM.lane);
    const mergedLane = mergeSegs[0].toLane;
    expect(mergedLane).not.toBe(rowM.lane);

    const rowRoot = layout.rows[3];
    const branchSegs = rowRoot.segments.filter((s) => s.kind === "branch");
    expect(branchSegs).toHaveLength(1);
    expect(branchSegs[0].toLane).toBe(rowRoot.lane);
    // The converging lane is the one the merge opened.
    expect(branchSegs[0].fromLane).toBe(mergedLane);

    // root has no parents: lane fully closes (no straight continuation).
    expect(rowRoot.segments.some((s) => s.kind === "straight")).toBe(false);

    // The lane opened by the merge and closed at root must be free again,
    // i.e. a subsequent unrelated tip should be able to reuse lane index 0/1.
    const nodes2 = nodes.concat([node("N")]);
    const layout2 = new SwimlaneLayoutEngine().compute(nodes2);
    expect(layout2.laneCount).toBe(2); // N does not push a 3rd concurrent lane
  });

  it("keeps laneCount minimal by reusing a freed lane across concurrent branches", () => {
    // Three independent branch tips, but branch2 ends (root) before branch3
    // even appears, so at most 2 lanes should ever be concurrently active.
    const nodes = [
      node("t1", "a1"),
      node("t2", "a2"),
      node("a1", "base"),
      node("a2"), // root: branch2 ends here
      node("t3", "a3"), // appears only after a2's lane freed
      node("a3", "base"),
      node("base"),
    ];
    const layout = new SwimlaneLayoutEngine().compute(nodes);

    expect(layout.laneCount).toBe(2);
    expect(layout.rows).toHaveLength(7);
  });

  it("supports an octopus merge with 3+ parents", () => {
    const nodes = [
      node("M", "P1", "P2", "P3"),
      node("P1"),
      node("P2"),
      node("P3"),
    ];
    const layout = new SwimlaneLayoutEngine().compute(nodes);

    const rowM = layout.rows[0];
    const mergeSegs = rowM.segments.filter((s) => s.kind === "merge");
    expect(mergeSegs).toHaveLength(2); // 2 extra parents beyond the first

    const laneSet = new Set<number>([rowM.lane, ...mergeSegs.map((s) => s.toLane)]);
    expect(laneSet.size).toBe(3); // myLane + 2 new lanes, all distinct

    expect(layout.laneCount).toBe(3);
  });

  it("handles a root commit and multiple independent roots", () => {
    const nodes = [node("only-root")];
    const layout = new SwimlaneLayoutEngine().compute(nodes);
    expect(layout.rows).toHaveLength(1);
    expect(layout.rows[0].segments).toHaveLength(0);
    expect(layout.laneCount).toBe(1);

    const multi = [node("r1"), node("r2"), node("r3")];
    const layoutMulti = new SwimlaneLayoutEngine().compute(multi);
    expect(layoutMulti.laneCount).toBe(1); // each root opens & immediately closes its lane
    for (const row of layoutMulti.rows) {
      expect(row.segments).toHaveLength(0);
    }
  });

  it("keeps every intermediate row of a long-lived lane self-contained (no gaps)", () => {
    // A lane opened by a merge at row 0 must be traceable via a straight
    // segment on every row until it converges back, with no missing row.
    const nodes = [
      node("M", "A1", "B1"),
      node("A1", "A2"),
      node("A2", "A3"),
      node("A3", "base"),
      node("B1", "base"),
      node("base"),
    ];
    const layout = new SwimlaneLayoutEngine().compute(nodes);

    const rowM = layout.rows[0];
    const bLane = rowM.segments.find((s) => s.kind === "merge")!.toLane;

    // Rows 1..3 (A1, A2, A3) must each carry a straight passthrough for bLane.
    for (let i = 1; i <= 3; i++) {
      const row = layout.rows[i];
      const onB = segmentsForLane(row, bLane);
      expect(onB.length).toBeGreaterThan(0);
      expect(onB.every((s) => s.kind === "straight" && s.fromLane === s.toLane)).toBe(
        true,
      );
    }

    // Row 4 (B1) is where bLane's node sits and it converges into base at row 5.
    expect(layout.rows[4].lane).toBe(bLane);
    const rowBase = layout.rows[5];
    expect(rowBase.segments.some((s) => s.kind === "branch" && s.toLane === rowBase.lane))
      .toBe(true);
  });

  it("extend() continues lane state incrementally from a prior compute()", () => {
    const engine = new SwimlaneLayoutEngine();
    const first = engine.compute([node("C", "B"), node("B", "A")]);
    expect(first.rows).toHaveLength(2);
    expect(first.rows[1].segments).toHaveLength(1); // B -> A straight, lane open

    const extended = engine.extend(first, [node("A")]);
    expect(extended.rows).toHaveLength(3);
    // A joins the still-open lane from B, and closes it (root).
    expect(extended.rows[2].lane).toBe(first.rows[1].lane);
    expect(extended.rows[2].segments).toHaveLength(0);
    expect(extended.laneCount).toBe(1);

    // All rows across compute+extend stay self-contained/continuous.
    for (const row of extended.rows) {
      expect(row.index).toBeGreaterThanOrEqual(0);
    }
    expect(extended.rows.map((r) => r.index)).toEqual([0, 1, 2]);
  });

  it("extend() falls back gracefully when prev is not this engine's own layout", () => {
    const producer = new SwimlaneLayoutEngine();
    const prev = producer.compute([node("X", "Y"), node("Y")]);

    const stranger = new SwimlaneLayoutEngine();
    const extended = stranger.extend(prev, [node("Z")]);

    expect(extended.rows).toHaveLength(3);
    expect(extended.rows[2].commit).toBe("Z");
    expect(extended.rows[2].index).toBe(2);
  });
});
