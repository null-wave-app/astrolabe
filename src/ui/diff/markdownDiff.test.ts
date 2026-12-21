import { describe, expect, it } from "vitest";

import {
  diffMarkdownBlocks,
  parseInline,
  parseMarkdownBlock,
  splitMarkdownBlocks,
} from "./markdownDiff";

describe("splitMarkdownBlocks", () => {
  it("splits paragraphs separated by blank lines", () => {
    expect(splitMarkdownBlocks("para1\nline2\n\npara2")).toEqual(["para1\nline2", "para2"]);
  });

  it("keeps a fenced code block as one block even with blank lines inside", () => {
    const text = "before\n\n```js\nconst a = 1;\n\nconsole.log(a);\n```\n\nafter";
    const blocks = splitMarkdownBlocks(text);
    expect(blocks).toEqual([
      "before",
      "```js\nconst a = 1;\n\nconsole.log(a);\n```",
      "after",
    ]);
  });

  it("splits headings and horizontal rules into their own block", () => {
    const text = "# Title\ntext line\n\n---\n\nmore";
    expect(splitMarkdownBlocks(text)).toEqual(["# Title", "text line", "---", "more"]);
  });

  it("groups consecutive list items without blank lines into one block", () => {
    const text = "- one\n- two\n- three";
    expect(splitMarkdownBlocks(text)).toEqual(["- one\n- two\n- three"]);
  });

  it("returns an empty array for empty text", () => {
    expect(splitMarkdownBlocks("")).toEqual([]);
  });
});

describe("diffMarkdownBlocks", () => {
  it("marks all blocks as same when texts are identical", () => {
    const text = "# Title\n\npara one";
    const entries = diffMarkdownBlocks(text, text);
    expect(entries.every((e) => e.status === "same")).toBe(true);
    expect(entries.map((e) => e.newBlock)).toEqual(["# Title", "para one"]);
  });

  it("marks every block as added when old side is empty (new file)", () => {
    const entries = diffMarkdownBlocks("", "# Title\n\npara one");
    expect(entries.every((e) => e.status === "added")).toBe(true);
    expect(entries).toHaveLength(2);
  });

  it("marks every block as removed when new side is empty (deleted file)", () => {
    const entries = diffMarkdownBlocks("# Title\n\npara one", "");
    expect(entries.every((e) => e.status === "removed")).toBe(true);
    expect(entries).toHaveLength(2);
  });

  it("detects a modified block at the same position", () => {
    const entries = diffMarkdownBlocks("# Old title", "# New title");
    expect(entries).toEqual([
      { status: "modified", oldBlock: "# Old title", newBlock: "# New title" },
    ]);
  });

  it("detects an inserted block between two unchanged anchors", () => {
    const oldText = "para A\n\npara C";
    const newText = "para A\n\npara B\n\npara C";
    const entries = diffMarkdownBlocks(oldText, newText);
    expect(entries.map((e) => e.status)).toEqual(["same", "added", "same"]);
    expect(entries[1].newBlock).toBe("para B");
  });

  it("detects a removed block between two unchanged anchors", () => {
    const oldText = "para A\n\npara B\n\npara C";
    const newText = "para A\n\npara C";
    const entries = diffMarkdownBlocks(oldText, newText);
    expect(entries.map((e) => e.status)).toEqual(["same", "removed", "same"]);
    expect(entries[1].oldBlock).toBe("para B");
  });
});

describe("parseInline", () => {
  it("returns a single text segment for plain text", () => {
    expect(parseInline("hello world")).toEqual([{ type: "text", text: "hello world" }]);
  });

  it("parses bold, italic, code and links", () => {
    expect(parseInline("a **b** c")).toEqual([
      { type: "text", text: "a " },
      { type: "bold", text: "b" },
      { type: "text", text: " c" },
    ]);
    expect(parseInline("a *b* c")).toEqual([
      { type: "text", text: "a " },
      { type: "italic", text: "b" },
      { type: "text", text: " c" },
    ]);
    expect(parseInline("a `b` c")).toEqual([
      { type: "text", text: "a " },
      { type: "code", text: "b" },
      { type: "text", text: " c" },
    ]);
    expect(parseInline("see [docs](https://example.com)")).toEqual([
      { type: "text", text: "see " },
      { type: "link", text: "docs", href: "https://example.com" },
    ]);
  });

  it("treats raw HTML-like text as plain text (no injection)", () => {
    const segments = parseInline("<script>alert(1)</script>");
    expect(segments).toEqual([{ type: "text", text: "<script>alert(1)</script>" }]);
  });

  it("leaves unmatched markers as literal text", () => {
    expect(parseInline("a * b")).toEqual([{ type: "text", text: "a * b" }]);
  });
});

describe("parseMarkdownBlock", () => {
  it("parses a heading with its level", () => {
    expect(parseMarkdownBlock("### Section")).toEqual({
      kind: "heading",
      level: 3,
      text: "Section",
    });
  });

  it("parses a horizontal rule", () => {
    expect(parseMarkdownBlock("---")).toEqual({ kind: "hr" });
  });

  it("parses a fenced code block and strips the fences", () => {
    expect(parseMarkdownBlock("```ts\nconst a = 1;\n```")).toEqual({
      kind: "code",
      lang: "ts",
      code: "const a = 1;",
    });
  });

  it("parses a blockquote", () => {
    expect(parseMarkdownBlock("> line one\n> line two")).toEqual({
      kind: "blockquote",
      lines: ["line one", "line two"],
    });
  });

  it("parses an unordered list", () => {
    expect(parseMarkdownBlock("- one\n- two")).toEqual({
      kind: "ul",
      items: ["one", "two"],
    });
  });

  it("parses an ordered list", () => {
    expect(parseMarkdownBlock("1. one\n2. two")).toEqual({
      kind: "ol",
      items: ["one", "two"],
    });
  });

  it("parses a GFM table with alignment and inline content", () => {
    expect(
      parseMarkdownBlock(
        "| Name | Count | Note |\n| :--- | ---: | :---: |\n| **A** | 2 | `x|y` |",
      ),
    ).toEqual({
      kind: "table",
      headers: ["Name", "Count", "Note"],
      alignments: ["left", "right", "center"],
      rows: [["**A**", "2", "`x|y`"]],
    });
  });

  it("accepts tables without outer pipes and unescapes escaped pipes", () => {
    expect(parseMarkdownBlock("Name | Value\n--- | ---\nA\\|B | C")).toEqual({
      kind: "table",
      headers: ["Name", "Value"],
      alignments: [null, null],
      rows: [["A|B", "C"]],
    });
  });

  it("does not mistake a non-table paragraph for a table", () => {
    expect(parseMarkdownBlock("one | two\nthree | four").kind).toBe("paragraph");
  });

  it("falls back to paragraph for plain text", () => {
    expect(parseMarkdownBlock("just text")).toEqual({
      kind: "paragraph",
      text: "just text",
    });
  });
});
