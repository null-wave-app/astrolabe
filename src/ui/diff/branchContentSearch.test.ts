import { describe, expect, it, vi } from "vitest";
import type { DiffSpec, FileDiff } from "../../domain/diff";
import { loadComparison, matchesPatch } from "./branchContentSearch";

const spec: DiffSpec = {
  source: { kind: "range", from: "main", to: "feature", mergeBase: true },
  options: { whitespace: "trim", ignoreCrAtEol: false, contextLines: 3 },
};
const files: FileDiff[] = ["items.csv", "map.png", "a.txt", "b.txt"].map(newPath => ({
  newPath, isBinary: newPath.endsWith(".png"), status: "modified", omitted: false, hunks: [],
}));

describe("branch content search", () => {
  it("keeps normal browsing lightweight and never counts empty patches as matches", async () => {
    const service = { diffFiles: vi.fn(async () => files), diff: vi.fn(async () => []) };
    const signal = new AbortController().signal;
    const rows = await loadComparison(service, spec, false, signal);
    expect(service.diffFiles).toHaveBeenCalledWith(spec, signal);
    expect(service.diff).not.toHaveBeenCalled();
    expect(rows.filter(file => matchesPatch(file, () => true))).toHaveLength(0);
  });

  it("searches a single range patch including deletions and surrounding lines", async () => {
    const csv: FileDiff = { ...files[0], hunks: [{
      oldStart: 1, newStart: 1, oldLines: 2, newLines: 2,
      lines: [
        { kind: "context", content: "ID,名前" },
        { kind: "del", content: "102,薬草" },
        { kind: "add", content: "102,ポーション" },
      ],
    }] };
    const service = { diffFiles: vi.fn(async () => files), diff: vi.fn(async () => [csv, ...files.slice(1)]) };
    const signal = new AbortController().signal;
    const rows = await loadComparison(service, spec, true, signal);
    const find = (term: string) => rows.filter(file => matchesPatch(file, line => line.includes(term)));
    expect(find("NO_MATCH_904")).toEqual([]);
    for (const term of ["ID", "薬草", "ポーション"]) expect(find(term)).toEqual([csv]);
    expect(service.diff).toHaveBeenCalledWith(spec, signal);
    expect(service.diff).toHaveBeenCalledTimes(1);
    expect(service.diffFiles).not.toHaveBeenCalled();
  });
});
