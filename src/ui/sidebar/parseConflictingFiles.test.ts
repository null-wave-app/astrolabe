import { describe, expect, it } from "vitest";

import { parseConflictingFiles } from "./SwitchConflictDialog";

describe("parseConflictingFiles", () => {
  it("extracts TAB-indented files from a checkout conflict", () => {
    const raw = [
      "error: Your local changes to the following files would be overwritten by checkout:",
      "\tsrc/foo.ts",
      "\tsrc/bar.ts",
      "Please commit your changes or stash them before you switch branches.",
      "Aborting",
    ].join("\n");
    expect(parseConflictingFiles(raw)).toEqual(["src/foo.ts", "src/bar.ts"]);
  });

  it("handles the 'by switch:' header", () => {
    const raw = [
      "error: Your local changes to the following files would be overwritten by switch:",
      "\tsrc/foo.ts",
      "Please commit your changes or stash them before you switch branches.",
    ].join("\n");
    expect(parseConflictingFiles(raw)).toEqual(["src/foo.ts"]);
  });

  it("handles the untracked working tree variant", () => {
    const raw = [
      "error: The following untracked working tree files would be overwritten by checkout:",
      "\tnew.txt",
      "\tdir/other.txt",
      "Please move or remove them before you switch branches.",
      "Aborting",
    ].join("\n");
    expect(parseConflictingFiles(raw)).toEqual(["new.txt", "dir/other.txt"]);
  });

  it("handles space-indented paths", () => {
    const raw = [
      "error: Your local changes to the following files would be overwritten by checkout:",
      "    src/foo.ts",
      "Please commit your changes or stash them before you switch branches.",
    ].join("\n");
    expect(parseConflictingFiles(raw)).toEqual(["src/foo.ts"]);
  });

  it("merges multiple blocks and dedupes", () => {
    const raw = [
      "error: Your local changes to the following files would be overwritten by checkout:",
      "\tsrc/foo.ts",
      "Please commit your changes or stash them before you switch branches.",
      "error: The following untracked working tree files would be overwritten by checkout:",
      "\tsrc/foo.ts",
      "\tsrc/baz.ts",
      "Please move or remove them before you switch branches.",
    ].join("\n");
    expect(parseConflictingFiles(raw)).toEqual(["src/foo.ts", "src/baz.ts"]);
  });

  it("handles CRLF line endings", () => {
    const raw =
      "error: Your local changes to the following files would be overwritten by checkout:\r\n" +
      "\tsrc/foo.ts\r\n" +
      "Please commit your changes or stash them before you switch branches.\r\n";
    expect(parseConflictingFiles(raw)).toEqual(["src/foo.ts"]);
  });

  it("returns an empty array when there is no conflict block", () => {
    expect(parseConflictingFiles("fatal: some unrelated error")).toEqual([]);
    expect(parseConflictingFiles("")).toEqual([]);
  });
});
