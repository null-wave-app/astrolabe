import { describe, expect, it } from "vitest";

import { isDelimitedText, isSpreadsheet } from "./spreadsheetKind";

describe("isSpreadsheet", () => {
  it("detects spreadsheet extensions (case-insensitive)", () => {
    for (const p of ["book.xlsx", "macro.xlsm", "X/Y/Z.XLSX", "path/to/file.XlSm"]) {
      expect(isSpreadsheet(p)).toBe(true);
    }
  });

  it("returns false for non-spreadsheet files", () => {
    for (const p of ["main.ts", "README.md", "style.css", "data.json", "Makefile", "old.xls"]) {
      expect(isSpreadsheet(p)).toBe(false);
    }
  });

  it("returns false for missing/edge inputs", () => {
    expect(isSpreadsheet(null)).toBe(false);
    expect(isSpreadsheet(undefined)).toBe(false);
    expect(isSpreadsheet("")).toBe(false);
    expect(isSpreadsheet("noext")).toBe(false);
    expect(isSpreadsheet("trailingdot.")).toBe(false);
    expect(isSpreadsheet(".xlsxhidden")).toBe(false); // no extension after the leading dot
  });

  it("does not treat csv/tsv as OOXML spreadsheets (separate model path)", () => {
    expect(isSpreadsheet("data.csv")).toBe(false);
    expect(isSpreadsheet("data.tsv")).toBe(false);
  });
});

describe("isDelimitedText", () => {
  it("detects .csv/.tsv (case-insensitive)", () => {
    for (const p of ["data.csv", "data.tsv", "X/Y/Z.CSV", "path/to/file.TsV"]) {
      expect(isDelimitedText(p)).toBe(true);
    }
  });

  it("returns false for OOXML and other files", () => {
    for (const p of ["book.xlsx", "macro.xlsm", "main.ts", "README.md", null, undefined, "", "noext"]) {
      expect(isDelimitedText(p)).toBe(false);
    }
  });
});
