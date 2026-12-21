import { describe, expect, it } from "vitest";

import { conflictResolutionDescription } from "./conflictUndo";

describe("conflictResolutionDescription", () => {
  it("単一ファイルはパスをそのまま出す", () => {
    expect(conflictResolutionDescription(["text.txt"], "feature/x")).toBe(
      "text.txt を feature/x で解決",
    );
  });

  it("複数ファイルは件数に畳む", () => {
    expect(conflictResolutionDescription(["a", "b", "c"], "両方")).toBe("3ファイル を 両方 で解決");
  });

  it("2 件でも件数表記になる", () => {
    expect(conflictResolutionDescription(["a", "b"], "相手")).toBe("2ファイル を 相手 で解決");
  });
});
