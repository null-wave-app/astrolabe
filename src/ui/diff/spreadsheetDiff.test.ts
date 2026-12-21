import { describe, expect, it } from "vitest";

import type { CellModel, DrawingAnchor, SheetModel } from "../../domain/diff";
import {
  alignRows,
  colNumToLetter,
  computeGridRows,
  diffDrawings,
  diffSheets,
  filterSheetTabs,
} from "./spreadsheetDiff";

function cell(overrides: Partial<CellModel> = {}): CellModel {
  return {
    addr: "A1",
    row: 1,
    col: 1,
    value: "",
    kind: "empty",
    ...overrides,
  };
}

function sheet(cells: CellModel[]): SheetModel {
  return { name: "Sheet1", index: 0, cells };
}

describe("colNumToLetter", () => {
  it("converts 1-based column numbers to Excel letters", () => {
    expect(colNumToLetter(1)).toBe("A");
    expect(colNumToLetter(26)).toBe("Z");
    expect(colNumToLetter(27)).toBe("AA");
    expect(colNumToLetter(52)).toBe("AZ");
    expect(colNumToLetter(53)).toBe("BA");
    expect(colNumToLetter(702)).toBe("ZZ");
    expect(colNumToLetter(703)).toBe("AAA");
    // 実データ最大列 DH = 112
    expect(colNumToLetter(112)).toBe("DH");
  });

  it("returns empty string for non-positive input", () => {
    expect(colNumToLetter(0)).toBe("");
    expect(colNumToLetter(-3)).toBe("");
  });
});

/** 1 列だけの行を作る（value のみ）。 */
function rowCell(row: number, value: string, extra: Partial<CellModel> = {}): CellModel {
  return cell({ addr: `A${row}`, row, col: 1, value, kind: "string", ...extra });
}
/** aligned 行の全セルを平坦化。 */
function allCells(d: ReturnType<typeof diffSheets>) {
  return d.rows.flatMap((r) => r.cells);
}

describe("alignRows", () => {
  it("returns [] for two empty key lists", () => {
    expect(alignRows([], [])).toEqual([]);
  });

  it("pure add / pure remove", () => {
    expect(alignRows([], ["A"])).toEqual([{ kind: "added", newRow: 1 }]);
    expect(alignRows(["A"], [])).toEqual([{ kind: "removed", oldRow: 1 }]);
  });

  it("mid insertion stays isolated (no chain): anchors keep matching", () => {
    expect(alignRows(["A", "B", "C"], ["A", "X", "B", "C"])).toEqual([
      { kind: "matched", oldRow: 1, newRow: 1 },
      { kind: "added", newRow: 2 },
      { kind: "matched", oldRow: 2, newRow: 3 },
      { kind: "matched", oldRow: 3, newRow: 4 },
    ]);
  });

  it("mid deletion is a removed row, later anchors keep matching", () => {
    expect(alignRows(["A", "B", "C"], ["A", "C"])).toEqual([
      { kind: "matched", oldRow: 1, newRow: 1 },
      { kind: "removed", oldRow: 2 },
      { kind: "matched", oldRow: 3, newRow: 2 },
    ]);
  });

  it("gap rows pair positionally as matched (row content change, not remove+add)", () => {
    expect(alignRows(["A", "B"], ["A", "B2"])).toEqual([
      { kind: "matched", oldRow: 1, newRow: 1 },
      { kind: "matched", oldRow: 2, newRow: 2 },
    ]);
  });
});

describe("diffSheets (row-aligned)", () => {
  it("returns an empty, unchanged diff for two empty/undefined sheets", () => {
    const d = diffSheets(undefined, undefined);
    expect(d.rows).toEqual([]);
    expect(d.changed).toBe(false);
    expect(d.maxCol).toBe(0);
  });

  it("classifies same / modified / added / removed cells within a matched row", () => {
    const oldS = sheet([
      cell({ addr: "A1", row: 1, col: 1, value: "keep", kind: "string" }),
      cell({ addr: "B1", row: 1, col: 2, value: "old", kind: "string" }),
      cell({ addr: "C1", row: 1, col: 3, value: "gone", kind: "string" }),
    ]);
    const newS = sheet([
      cell({ addr: "A1", row: 1, col: 1, value: "keep", kind: "string" }),
      cell({ addr: "B1", row: 1, col: 2, value: "new", kind: "string" }),
      cell({ addr: "D1", row: 1, col: 4, value: "fresh", kind: "string" }),
    ]);
    const d = diffSheets(oldS, newS);
    expect(d.changed).toBe(true);
    expect(d.maxCol).toBe(4);
    expect(d.rows).toHaveLength(1);
    expect(d.rows[0].kind).toBe("matched");

    const byCol = new Map(d.rows[0].cells.map((c) => [c.col, c]));
    expect(byCol.get(1)?.status).toBe("same");
    expect(byCol.get(2)?.status).toBe("modified");
    expect(byCol.get(2)?.oldValue).toBe("old");
    expect(byCol.get(2)?.newValue).toBe("new");
    expect(byCol.get(3)?.status).toBe("removed");
    expect(byCol.get(4)?.status).toBe("added");
  });

  it("a mid-inserted row is the only added row; following rows stay same (no chain)", () => {
    const oldS = sheet([rowCell(1, "A"), rowCell(2, "B"), rowCell(3, "C")]);
    const newS = sheet([rowCell(1, "A"), rowCell(2, "X"), rowCell(3, "B"), rowCell(4, "C")]);
    const d = diffSheets(oldS, newS);
    expect(d.rows.map((r) => r.kind)).toEqual(["matched", "added", "matched", "matched"]);
    expect(d.rows.map((r) => r.changed)).toEqual([false, true, false, false]);
    expect(d.rows[1].newRow).toBe(2); // 挿入行は new 行2
    // 後続の B/C 行は same のまま（誤差分の連鎖なし）。
    expect(d.rows[2].cells.every((c) => c.status === "same")).toBe(true);
    expect(d.rows[3].cells.every((c) => c.status === "same")).toBe(true);
  });

  it("a single changed cell keeps the row matched with a modified cell", () => {
    const oldS = sheet([rowCell(1, "A"), rowCell(2, "B"), rowCell(3, "C")]);
    const newS = sheet([rowCell(1, "A"), rowCell(2, "B-edited"), rowCell(3, "C")]);
    const d = diffSheets(oldS, newS);
    expect(d.rows.map((r) => r.kind)).toEqual(["matched", "matched", "matched"]);
    const changedRow = d.rows[1];
    expect(changedRow.changed).toBe(true);
    expect(changedRow.oldRow).toBe(2);
    expect(changedRow.newRow).toBe(2);
    expect(changedRow.cells[0].status).toBe("modified");
    expect(changedRow.cells[0].oldValue).toBe("B");
    expect(changedRow.cells[0].newValue).toBe("B-edited");
  });

  it("a deleted row is removed; a pure new/deleted sheet is all added/removed", () => {
    const oldS = sheet([rowCell(1, "A"), rowCell(2, "B"), rowCell(3, "C")]);
    const newS = sheet([rowCell(1, "A"), rowCell(2, "C")]);
    const d = diffSheets(oldS, newS);
    expect(d.rows.map((r) => r.kind)).toEqual(["matched", "removed", "matched"]);
    expect(d.rows[1].oldRow).toBe(2);

    const added = diffSheets(undefined, newS);
    expect(added.rows.every((r) => r.kind === "added")).toBe(true);
    expect(allCells(added).every((c) => c.status === "added" && !c.formulaChanged)).toBe(true);

    const removed = diffSheets(oldS, undefined);
    expect(removed.rows.every((r) => r.kind === "removed")).toBe(true);
    expect(allCells(removed).every((c) => c.status === "removed" && !c.formulaChanged)).toBe(true);
  });

  it("detects formula-only changes even when the value is identical (row stays matched)", () => {
    const oldS = sheet([
      cell({ addr: "A1", row: 1, col: 1, value: "100", formula: "B2*C2", kind: "number" }),
    ]);
    const newS = sheet([
      cell({ addr: "A1", row: 1, col: 1, value: "100", formula: "B2*C2*1.1", kind: "number" }),
    ]);
    const d = diffSheets(oldS, newS);
    expect(d.changed).toBe(true);
    expect(d.rows[0].kind).toBe("matched");
    const c = d.rows[0].cells[0];
    expect(c.status).toBe("same"); // 値は一致
    expect(c.formulaChanged).toBe(true); // 数式だけ変わった
  });

  it("does not flag anything when nothing changed", () => {
    const oldS = sheet([rowCell(1, "x"), rowCell(2, "y")]);
    const newS = sheet([rowCell(1, "x"), rowCell(2, "y")]);
    const d = diffSheets(oldS, newS);
    expect(d.changed).toBe(false);
    expect(d.rows.every((r) => !r.changed)).toBe(true);
    expect(allCells(d).every((c) => c.status === "same")).toBe(true);
  });

  describe("comment/note diff", () => {
    it("flags commentChanged when a comment is added", () => {
      const oldS = sheet([cell({ addr: "A1", row: 1, col: 1, value: "v", kind: "string" })]);
      const newS = sheet([
        cell({ addr: "A1", row: 1, col: 1, value: "v", kind: "string", comment: "note" }),
      ]);
      const d = diffSheets(oldS, newS);
      const c = d.rows[0].cells[0];
      expect(c.status).toBe("same");
      expect(c.commentChanged).toBe(true);
      expect(c.oldComment).toBeUndefined();
      expect(c.newComment).toBe("note");
      expect(d.rows[0].changed).toBe(true);
      expect(d.changed).toBe(true);
    });

    it("flags commentChanged when a comment is removed", () => {
      const oldS = sheet([
        cell({ addr: "A1", row: 1, col: 1, value: "v", kind: "string", comment: "note" }),
      ]);
      const newS = sheet([cell({ addr: "A1", row: 1, col: 1, value: "v", kind: "string" })]);
      const d = diffSheets(oldS, newS);
      const c = d.rows[0].cells[0];
      expect(c.status).toBe("same");
      expect(c.commentChanged).toBe(true);
      expect(c.oldComment).toBe("note");
      expect(c.newComment).toBeUndefined();
      expect(d.rows[0].changed).toBe(true);
    });

    it("flags commentChanged when the comment text changes but value/formula stay the same", () => {
      const oldS = sheet([
        cell({ addr: "A1", row: 1, col: 1, value: "v", kind: "string", comment: "旧メモ" }),
      ]);
      const newS = sheet([
        cell({ addr: "A1", row: 1, col: 1, value: "v", kind: "string", comment: "新メモ" }),
      ]);
      const d = diffSheets(oldS, newS);
      const c = d.rows[0].cells[0];
      // 値は一致のまま same、しかしコメントは変わっているので commentChanged=true。
      expect(c.status).toBe("same");
      expect(c.commentChanged).toBe(true);
      expect(d.rows[0].changed).toBe(true);
      expect(d.changed).toBe(true);
    });

    it("keeps commentChanged false when the comment is identical on both sides", () => {
      const oldS = sheet([
        cell({ addr: "A1", row: 1, col: 1, value: "v", kind: "string", comment: "同じ" }),
      ]);
      const newS = sheet([
        cell({ addr: "A1", row: 1, col: 1, value: "v", kind: "string", comment: "同じ" }),
      ]);
      const d = diffSheets(oldS, newS);
      const c = d.rows[0].cells[0];
      expect(c.commentChanged).toBe(false);
      expect(d.rows[0].changed).toBe(false);
      expect(d.changed).toBe(false);
    });

    it("surfaces a comment-only cell (no value/formula) present on both sides", () => {
      const oldS = sheet([
        cell({ addr: "A1", row: 1, col: 1, value: "", kind: "empty", comment: "旧メモ" }),
      ]);
      const newS = sheet([
        cell({ addr: "A1", row: 1, col: 1, value: "", kind: "empty", comment: "新メモ" }),
      ]);
      const d = diffSheets(oldS, newS);
      expect(d.rows).toHaveLength(1);
      const c = d.rows[0].cells[0];
      expect(c.status).toBe("same");
      expect(c.oldValue).toBe("");
      expect(c.newValue).toBe("");
      expect(c.commentChanged).toBe(true);
      expect(c.oldComment).toBe("旧メモ");
      expect(c.newComment).toBe("新メモ");
      expect(d.rows[0].changed).toBe(true);
      expect(d.changed).toBe(true);
    });
  });
});

function img(overrides: Partial<DrawingAnchor> = {}): DrawingAnchor {
  return { sheetIndex: 0, kind: "image", fromRow: 0, fromCol: 0, ...overrides };
}
function shape(overrides: Partial<DrawingAnchor> = {}): DrawingAnchor {
  return { sheetIndex: 0, kind: "shape", fromRow: 0, fromCol: 0, ...overrides };
}

describe("diffDrawings", () => {
  it("returns empty for no drawings", () => {
    expect(diffDrawings([], [])).toEqual([]);
  });

  it("flags added (new only) and removed (old only)", () => {
    const old = [img({ mediaName: "xl/media/image1.png", fromRow: 1, fromCol: 1 })];
    const nw = [shape({ text: "MEMO", fromRow: 5, fromCol: 2 })];
    const d = diffDrawings(old, nw);
    // removed が先、added が後。
    expect(d.map((x) => x.status)).toEqual(["removed", "added"]);
    expect(d[0].anchor.mediaName).toBe("xl/media/image1.png");
    expect(d[1].anchor.text).toBe("MEMO");
  });

  it("flags moved when a matched drawing changes anchor position", () => {
    const key = "xl/media/image1.png";
    const old = [img({ mediaName: key, fromRow: 1, fromCol: 1 })];
    const nw = [img({ mediaName: key, fromRow: 3, fromCol: 4 })];
    const d = diffDrawings(old, nw);
    expect(d).toHaveLength(1);
    expect(d[0].status).toBe("moved");
    expect(d[0].oldAnchor?.fromRow).toBe(1);
    expect(d[0].anchor.fromRow).toBe(3);
  });

  it("flags textChanged when a shape at the same position changes text", () => {
    const old = [shape({ fromRow: 2, fromCol: 2, text: "旧メモ" })];
    const nw = [shape({ fromRow: 2, fromCol: 2, text: "新メモ" })];
    const d = diffDrawings(old, nw);
    expect(d).toHaveLength(1);
    expect(d[0].status).toBe("textChanged");
    expect(d[0].oldAnchor?.text).toBe("旧メモ");
    expect(d[0].anchor.text).toBe("新メモ");
  });

  it("flags same when position and text are unchanged", () => {
    const old = [shape({ fromRow: 2, fromCol: 2, text: "同じ" })];
    const nw = [shape({ fromRow: 2, fromCol: 2, text: "同じ" })];
    const d = diffDrawings(old, nw);
    expect(d).toHaveLength(1);
    expect(d[0].status).toBe("same");
  });
});

describe("filterSheetTabs", () => {
  const tabs = [
    { name: "Sheet1", changed: false },
    { name: "Sheet2", changed: true },
    { name: "Sheet3", changed: false },
  ];

  it('"all" returns every tab unchanged', () => {
    expect(filterSheetTabs(tabs, "all")).toEqual(tabs);
  });

  it('"changed" keeps only tabs with changed=true', () => {
    expect(filterSheetTabs(tabs, "changed")).toEqual([{ name: "Sheet2", changed: true }]);
  });

  it('"changed" returns [] when nothing changed', () => {
    const allSame = tabs.map((t) => ({ ...t, changed: false }));
    expect(filterSheetTabs(allSame, "changed")).toEqual([]);
  });

  it("returns [] for an empty input regardless of mode", () => {
    expect(filterSheetTabs([], "changed")).toEqual([]);
    expect(filterSheetTabs([], "all")).toEqual([]);
  });
});

describe("computeGridRows", () => {
  it("shows changed rows ±context and collapses the rest into gaps", () => {
    const items = computeGridRows(40, new Set([3, 30]), 2);
    // rows 1-5 (3±2), gap 6-27, rows 28-32 (30±2), gap 33-40
    const rows = items.filter((i) => i.type === "row").map((i) => (i as { row: number }).row);
    expect(rows).toEqual([1, 2, 3, 4, 5, 28, 29, 30, 31, 32]);

    const gaps = items.filter((i) => i.type === "gap") as {
      startRow: number;
      endRow: number;
      count: number;
    }[];
    expect(gaps).toEqual([
      { type: "gap", startRow: 6, endRow: 27, count: 22 },
      { type: "gap", startRow: 33, endRow: 40, count: 8 },
    ]);
  });

  it("returns empty for maxRow <= 0", () => {
    expect(computeGridRows(0, new Set([1]), 2)).toEqual([]);
  });

  it("makes the whole sheet one gap when nothing changed", () => {
    const items = computeGridRows(10, new Set(), 2);
    expect(items).toEqual([{ type: "gap", startRow: 1, endRow: 10, count: 10 }]);
  });

  it("clamps context at the sheet edges", () => {
    const items = computeGridRows(5, new Set([1]), 2);
    // 1±2 clamped to 1..3, then gap 4-5
    expect(items).toEqual([
      { type: "row", row: 1 },
      { type: "row", row: 2 },
      { type: "row", row: 3 },
      { type: "gap", startRow: 4, endRow: 5, count: 2 },
    ]);
  });

  it("merges adjacent changed rows without inserting a tiny gap", () => {
    const items = computeGridRows(10, new Set([3, 4]), 1);
    // 3±1 ∪ 4±1 = {2,3,4,5}; gaps 1-1 and 6-10
    expect(items).toEqual([
      { type: "gap", startRow: 1, endRow: 1, count: 1 },
      { type: "row", row: 2 },
      { type: "row", row: 3 },
      { type: "row", row: 4 },
      { type: "row", row: 5 },
      { type: "gap", startRow: 6, endRow: 10, count: 5 },
    ]);
  });
});
