import { describe, expect, it } from "vitest";

import {
  DEFAULT_COLUMN_ORDER,
  getCommitColumnOrder,
  moveColumn,
  setCommitColumnOrder,
  type CommitColumnId,
} from "./commitColumns";

describe("moveColumn — reordering columns via drag-and-drop drop position", () => {
  const order: CommitColumnId[] = ["hash", "message", "author", "date"];

  it("drops before the target: moves the dragged column to just ahead of it", () => {
    expect(moveColumn(order, "date", "hash", "before")).toEqual([
      "date",
      "hash",
      "message",
      "author",
    ]);
  });

  it("drops after the target: moves the dragged column to just behind it", () => {
    expect(moveColumn(order, "hash", "author", "after")).toEqual([
      "message",
      "author",
      "hash",
      "date",
    ]);
  });

  it("dropping a column onto itself is a no-op", () => {
    expect(moveColumn(order, "message", "message", "before")).toBe(order);
  });

  it("dropping onto an id absent from the order returns the order unchanged", () => {
    // Defensive: shouldn't happen in practice (targetId always comes from the same
    // rendered columnOrder), but guards against a stale closure calling with a
    // target that was just removed.
    const stale = order.filter((id) => id !== "author");
    expect(moveColumn(stale, "hash", "author", "before")).toBe(stale);
  });
});

describe("commit column order persistence — validates against DEFAULT_COLUMN_ORDER shape", () => {
  it("setCommitColumnOrder accepts any permutation of the default columns", () => {
    const permuted: CommitColumnId[] = ["date", "author", "message", "hash"];
    expect(setCommitColumnOrder(permuted)).toEqual(permuted);
  });

  it("setCommitColumnOrder falls back to the default when given a malformed order (missing column)", () => {
    const malformed = ["hash", "message", "author"] as CommitColumnId[];
    expect(setCommitColumnOrder(malformed)).toEqual(DEFAULT_COLUMN_ORDER);
  });

  it("setCommitColumnOrder falls back to the default when given duplicate columns", () => {
    const malformed = ["hash", "hash", "author", "date"] as CommitColumnId[];
    expect(setCommitColumnOrder(malformed)).toEqual(DEFAULT_COLUMN_ORDER);
  });

  it("getCommitColumnOrder returns the default order when no localStorage is available (node test env)", () => {
    expect(getCommitColumnOrder()).toEqual(DEFAULT_COLUMN_ORDER);
  });
});
