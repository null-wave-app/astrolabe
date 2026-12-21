import { describe, expect, it } from "vitest";

import type { CellModel, SheetModel } from "../../domain/diff";
import { rowMatchesQuery, sheetToTsv } from "./spreadsheetGrid";
import type { AlignedRow, DiffCell } from "./spreadsheetDiff";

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

describe("sheetToTsv", () => {
  it("returns empty string for undefined sheet", () => {
    expect(sheetToTsv(undefined)).toBe("");
  });

  it("returns empty string for a sheet with no cells", () => {
    expect(sheetToTsv(sheet([]))).toBe("");
  });

  it("builds a dense grid from sparse cells, filling blanks", () => {
    // A1 = "x" (row1,col1), C2 = "y" (row2,col3)
    const s = sheet([
      cell({ addr: "A1", row: 1, col: 1, value: "x", kind: "string" }),
      cell({ addr: "C2", row: 2, col: 3, value: "y", kind: "string" }),
    ]);
    const tsv = sheetToTsv(s);
    // 2 rows x 3 cols expected
    const rows = tsv.split("\n");
    expect(rows).toHaveLength(2);
    expect(rows[0].split("\t")).toEqual(["x", "", ""]);
    expect(rows[1].split("\t")).toEqual(["", "", "y"]);
  });

  it("uses value (not formula) for formula cells", () => {
    const s = sheet([
      cell({ addr: "A1", row: 1, col: 1, value: "42", formula: "1+41", kind: "number" }),
    ]);
    expect(sheetToTsv(s)).toBe("42");
  });
});

/** テスト用 DiffCell（既定は same セル）。 */
function diffCell(overrides: Partial<DiffCell> = {}): DiffCell {
  return {
    row: 1,
    col: 1,
    status: "same",
    formulaChanged: false,
    commentChanged: false,
    ...overrides,
  };
}

/** テスト用 AlignedRow（matched, cells 指定）。 */
function alignedRow(cells: DiffCell[], overrides: Partial<AlignedRow> = {}): AlignedRow {
  return {
    kind: "matched",
    oldRow: 1,
    newRow: 1,
    cells,
    changed: false,
    ...overrides,
  };
}

describe("rowMatchesQuery", () => {
  const row = alignedRow(
    [
      diffCell({ col: 1, oldValue: "Apple", newValue: "Apple" }),
      diffCell({ col: 2, oldValue: "Banana", newValue: "Banana" }),
      diffCell({ col: 3, oldValue: "Cherry", newValue: "Cherry" }),
    ],
    { newRow: 42, oldRow: 42 },
  );

  it("empty query matches every row (filter disabled)", () => {
    expect(rowMatchesQuery(row, "")).toBe(true);
    // 空白のみのクエリもトリムされて全行表示。
    expect(rowMatchesQuery(row, "   ")).toBe(true);
  });

  it("matches a case-insensitive substring in any column", () => {
    expect(rowMatchesQuery(row, "app")).toBe(true); // 1 列目
    expect(rowMatchesQuery(row, "NANA")).toBe(true); // 2 列目・大文字
    expect(rowMatchesQuery(row, "err")).toBe(true); // 3 列目・部分一致
  });

  it("returns false when no cell contains the query", () => {
    expect(rowMatchesQuery(row, "durian")).toBe(false);
  });

  it("matches against the row-header (display row number)", () => {
    expect(rowMatchesQuery(row, "42")).toBe(true);
    expect(rowMatchesQuery(row, "4")).toBe(true); // 部分一致
    expect(rowMatchesQuery(row, "99")).toBe(false);
  });

  it("matches old and new values independently (added/removed cells)", () => {
    const addedRow = alignedRow(
      [diffCell({ col: 1, status: "added", newValue: "OnlyNew" })],
      { kind: "added", oldRow: undefined, newRow: 5 },
    );
    const removedRow = alignedRow(
      [diffCell({ col: 1, status: "removed", oldValue: "OnlyOld" })],
      { kind: "removed", oldRow: 7, newRow: undefined },
    );
    expect(rowMatchesQuery(addedRow, "onlynew")).toBe(true);
    expect(rowMatchesQuery(removedRow, "onlyold")).toBe(true);
    // removed 行の行見出しは oldRow を使う。
    expect(rowMatchesQuery(removedRow, "7")).toBe(true);
  });

  it("does not throw on a row with no cells and no match", () => {
    const emptyRow = alignedRow([], { newRow: 3, oldRow: 3 });
    expect(rowMatchesQuery(emptyRow, "x")).toBe(false);
    expect(rowMatchesQuery(emptyRow, "3")).toBe(true); // 行番号のみヒット
  });
});
