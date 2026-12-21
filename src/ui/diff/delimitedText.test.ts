import { describe, expect, it } from "vitest";

import { delimitedToSpreadsheetModel, delimiterForPath, parseDelimited } from "./delimitedText";

describe("delimiterForPath", () => {
  it("maps csv → comma and tsv → tab (case-insensitive)", () => {
    expect(delimiterForPath("data.csv")).toBe(",");
    expect(delimiterForPath("x/y/Z.CSV")).toBe(",");
    expect(delimiterForPath("data.tsv")).toBe("\t");
    expect(delimiterForPath("path/to/file.TsV")).toBe("\t");
  });

  it("returns null for non-delimited / edge inputs", () => {
    for (const p of ["book.xlsx", "main.ts", "noext", "trailing.", null, undefined, ""]) {
      expect(delimiterForPath(p)).toBeNull();
    }
  });
});

describe("parseDelimited (CSV)", () => {
  it("parses a simple grid", () => {
    expect(parseDelimited("a,b,c\n1,2,3", ",")).toEqual([
      ["a", "b", "c"],
      ["1", "2", "3"],
    ]);
  });

  it("takes unquoted fields verbatim", () => {
    expect(parseDelimited("  spaced ,x", ",")).toEqual([["  spaced ", "x"]]);
  });

  it("handles quoted fields containing the delimiter", () => {
    expect(parseDelimited('"a,b",c', ",")).toEqual([["a,b", "c"]]);
  });

  it("handles escaped quotes ('' -> ')", () => {
    expect(parseDelimited('"a""b",c', ",")).toEqual([['a"b', "c"]]);
    expect(parseDelimited('"""quoted"""', ",")).toEqual([['"quoted"']]);
  });

  it("handles newlines inside quoted fields", () => {
    expect(parseDelimited('"line1\nline2",x', ",")).toEqual([["line1\nline2", "x"]]);
    expect(parseDelimited('"a\r\nb",x', ",")).toEqual([["a\r\nb", "x"]]);
  });

  it("treats a mid-field quote as literal (quote only opens at field start)", () => {
    expect(parseDelimited('a"b,c', ",")).toEqual([['a"b', "c"]]);
  });

  it("handles all three row terminators (\\r\\n, \\r, \\n)", () => {
    expect(parseDelimited("a\r\nb\rc\nd", ",")).toEqual([["a"], ["b"], ["c"], ["d"]]);
  });

  it("does not emit a spurious final empty row for a single trailing newline", () => {
    expect(parseDelimited("a\nb\n", ",")).toEqual([["a"], ["b"]]);
    expect(parseDelimited("a,b\r\n", ",")).toEqual([["a", "b"]]);
  });

  it("keeps an explicit empty line (does not drop a trailing empty last line)", () => {
    // "a\n\n" = 行1 "a" + 行2 空行（2つ目の \n が行2 を終端）。
    expect(parseDelimited("a\n\n", ",")).toEqual([["a"], [""]]);
  });

  it("keeps a trailing empty field (row ending with a delimiter)", () => {
    expect(parseDelimited("a,b,", ",")).toEqual([["a", "b", ""]]);
    expect(parseDelimited("c,\n", ",")).toEqual([["c", ""]]);
  });

  it("returns [] for empty input", () => {
    expect(parseDelimited("", ",")).toEqual([]);
  });

  it("tolerates ragged rows (different column counts)", () => {
    expect(parseDelimited("a,b,c\nd\ne,f", ",")).toEqual([["a", "b", "c"], ["d"], ["e", "f"]]);
  });
});

describe("parseDelimited (TSV)", () => {
  it("splits on tabs and keeps quotes literal", () => {
    expect(parseDelimited('a\t"b"\tc', "\t")).toEqual([["a", '"b"', "c"]]);
  });

  it("does not treat commas as delimiters", () => {
    expect(parseDelimited("a,b\tc", "\t")).toEqual([["a,b", "c"]]);
  });

  it("still handles CRLF row terminators", () => {
    expect(parseDelimited("a\tb\r\nc\td", "\t")).toEqual([
      ["a", "b"],
      ["c", "d"],
    ]);
  });
});

describe("delimitedToSpreadsheetModel", () => {
  it("builds a single sheet with the given name and no media/macros/drawings", () => {
    const model = delimitedToSpreadsheetModel([["a", "b"]], "data.csv");
    expect(model.sheets).toHaveLength(1);
    expect(model.sheets[0].name).toBe("data.csv");
    expect(model.sheets[0].index).toBe(0);
    expect(model.media).toEqual([]);
    expect(model.macros).toEqual([]);
    expect(model.drawings).toEqual([]);
    expect(model.unsupported).toBe(false);
  });

  it("assigns 1-based row/col and A1 addresses", () => {
    const model = delimitedToSpreadsheetModel(
      [
        ["x", "y"],
        ["z", "w"],
      ],
      "s",
    );
    const cells = model.sheets[0].cells;
    expect(cells.map((c) => `${c.addr}=${c.value}`)).toEqual([
      "A1=x",
      "B1=y",
      "A2=z",
      "B2=w",
    ]);
    expect(cells[0]).toMatchObject({ row: 1, col: 1, kind: "string" });
    expect(cells[3]).toMatchObject({ row: 2, col: 2, kind: "string" });
  });

  it("pads ragged rows to the max width with empty cells (rectangular grid)", () => {
    const model = delimitedToSpreadsheetModel([["a", "b", "c"], ["d"]], "s");
    const cells = model.sheets[0].cells;
    // 2 行 × 3 列 = 6 セル（短い行はパディング）。
    expect(cells).toHaveLength(6);
    const secondRow = cells.filter((c) => c.row === 2);
    expect(secondRow.map((c) => c.value)).toEqual(["d", "", ""]);
    // パディングセルは kind "empty"。
    expect(secondRow[1]).toMatchObject({ col: 2, value: "", kind: "empty" });
  });

  it("marks empty-string cells as kind 'empty'", () => {
    const model = delimitedToSpreadsheetModel([["", "x"]], "s");
    expect(model.sheets[0].cells[0]).toMatchObject({ value: "", kind: "empty" });
    expect(model.sheets[0].cells[1]).toMatchObject({ value: "x", kind: "string" });
  });

  it("produces an empty single sheet for no rows", () => {
    const model = delimitedToSpreadsheetModel([], "empty.csv");
    expect(model.sheets).toHaveLength(1);
    expect(model.sheets[0].cells).toEqual([]);
  });
});
