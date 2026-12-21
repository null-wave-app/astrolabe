import { describe, expect, it } from "vitest";

import { isHtmlPath, isMarkdownPath, routeDiffPath } from "./diffRouting";

describe("isMarkdownPath", () => {
  it("detects .md/.markdown (case-insensitive)", () => {
    for (const p of ["a.md", "notes.MARKDOWN", "x/y/z.Md"]) {
      expect(isMarkdownPath(p)).toBe(true);
    }
  });

  it("returns false for non-markdown files", () => {
    for (const p of ["main.ts", "style.css", null, undefined, "", "noext"]) {
      expect(isMarkdownPath(p)).toBe(false);
    }
  });
});

describe("isHtmlPath", () => {
  it("detects .html/.htm (case-insensitive)", () => {
    for (const p of ["index.html", "page.HTM", "x/y/z.Html"]) {
      expect(isHtmlPath(p)).toBe(true);
    }
  });

  it("returns false for non-html files", () => {
    for (const p of ["main.ts", "style.css", null, undefined, "", "noext"]) {
      expect(isHtmlPath(p)).toBe(false);
    }
  });
});

describe("routeDiffPath", () => {
  it("routes PSD files to the layer comparison viewer", () => {
    expect(routeDiffPath("art/cover.PSD")).toBe("psd");
  });
  it("routes spreadsheet extensions first", () => {
    expect(routeDiffPath("book.xlsx")).toBe("spreadsheet");
    expect(routeDiffPath("macro.xlsm")).toBe("spreadsheet");
  });

  it("routes csv/tsv to the spreadsheet grid (text-derived model path)", () => {
    expect(routeDiffPath("data.csv")).toBe("spreadsheet");
    expect(routeDiffPath("data.tsv")).toBe("spreadsheet");
  });

  it("routes image/video extensions to media", () => {
    for (const p of ["photo.png", "pic.jpg", "clip.mp4", "movie.webm"]) {
      expect(routeDiffPath(p)).toBe("media");
    }
  });

  it("routes .md/.markdown to markdown", () => {
    expect(routeDiffPath("README.md")).toBe("markdown");
    expect(routeDiffPath("notes.markdown")).toBe("markdown");
  });

  it("routes .html/.htm to html", () => {
    expect(routeDiffPath("index.html")).toBe("html");
    expect(routeDiffPath("page.htm")).toBe("html");
  });

  it("falls back to text (Monaco) for everything else", () => {
    for (const p of ["main.ts", "style.css", "data.json", "Makefile", null, undefined, ""]) {
      expect(routeDiffPath(p)).toBe("text");
    }
  });

  it("prioritizes spreadsheet/media over markdown/html-looking extensions", () => {
    // 拡張子判定は排他的（同じファイルが2つ以上のカテゴリに同時該当することはない）が、
    // 優先順位が意図通り(スプレッドシート→メディア→md→html→text)であることを明示しておく。
    expect(routeDiffPath("weird.xlsx")).toBe("spreadsheet");
    expect(routeDiffPath("weird.png")).toBe("media");
  });
});
