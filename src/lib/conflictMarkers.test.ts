import { describe, expect, it } from "vitest";

import { hasConflictMarkers, resolveConflicts } from "./conflictMarkers";

const block = [
  "line 1",
  "<<<<<<< HEAD",
  "our change",
  "=======",
  "their change",
  ">>>>>>> feature/x",
  "line 2",
].join("\n");

describe("hasConflictMarkers", () => {
  it("detects a complete conflict block", () => {
    expect(hasConflictMarkers(block)).toBe(true);
  });

  it("returns false for plain text", () => {
    expect(hasConflictMarkers("just\nsome\ntext")).toBe(false);
  });

  it("returns false when only a partial marker is present", () => {
    expect(hasConflictMarkers("<<<<<<< HEAD\nfoo\n")).toBe(false);
  });
});

describe("resolveConflicts — single block", () => {
  it("ours keeps only our side", () => {
    expect(resolveConflicts(block, "ours")).toBe("line 1\nour change\nline 2");
  });

  it("theirs keeps only their side", () => {
    expect(resolveConflicts(block, "theirs")).toBe("line 1\ntheir change\nline 2");
  });

  it("both keeps our side then their side", () => {
    expect(resolveConflicts(block, "both")).toBe(
      "line 1\nour change\ntheir change\nline 2",
    );
  });
});

describe("resolveConflicts — multiple blocks", () => {
  const two = [
    "a",
    "<<<<<<< HEAD",
    "o1",
    "=======",
    "t1",
    ">>>>>>> b",
    "middle",
    "<<<<<<< HEAD",
    "o2",
    "=======",
    "t2",
    ">>>>>>> b",
    "z",
  ].join("\n");

  it("resolves every block with ours", () => {
    expect(resolveConflicts(two, "ours")).toBe("a\no1\nmiddle\no2\nz");
  });

  it("resolves every block with theirs", () => {
    expect(resolveConflicts(two, "theirs")).toBe("a\nt1\nmiddle\nt2\nz");
  });
});

describe("resolveConflicts — diff3 with base section", () => {
  const diff3 = [
    "top",
    "<<<<<<< HEAD",
    "ours line",
    "||||||| merged common ancestors",
    "base line",
    "=======",
    "theirs line",
    ">>>>>>> other",
    "bottom",
  ].join("\n");

  it("ours ignores the base section", () => {
    expect(resolveConflicts(diff3, "ours")).toBe("top\nours line\nbottom");
  });

  it("theirs ignores the base section", () => {
    expect(resolveConflicts(diff3, "theirs")).toBe("top\ntheirs line\nbottom");
  });

  it("both ignores the base section", () => {
    expect(resolveConflicts(diff3, "both")).toBe("top\nours line\ntheirs line\nbottom");
  });
});

describe("resolveConflicts — passthrough", () => {
  it("returns text without markers unchanged", () => {
    const text = "no conflicts\nhere\nat all\n";
    expect(resolveConflicts(text, "ours")).toBe(text);
    expect(resolveConflicts(text, "both")).toBe(text);
  });

  it("preserves CRLF line endings in non-conflict lines", () => {
    const crlf = "a\r\n<<<<<<< HEAD\r\nours\r\n=======\r\ntheirs\r\n>>>>>>> b\r\nz\r\n";
    // split("\n") leaves the \r attached; ours side keeps its \r, surrounding lines too.
    expect(resolveConflicts(crlf, "ours")).toBe("a\r\nours\r\nz\r\n");
  });
});
