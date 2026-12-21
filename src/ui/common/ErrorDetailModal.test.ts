import { describe, expect, it } from "vitest";

import { sanitizeRawText } from "./ErrorDetailModal";

describe("sanitizeRawText", () => {
  it("passes through a normal string unchanged", () => {
    expect(sanitizeRawText("fatal: cannot continue")).toBe("fatal: cannot continue");
  });

  it("coerces non-string / nullish values to a string (never returns an object)", () => {
    expect(sanitizeRawText(undefined)).toBe("");
    expect(sanitizeRawText(null)).toBe("");
    expect(sanitizeRawText(42)).toBe("42");
    expect(typeof sanitizeRawText({ code: 128, msg: "x" })).toBe("string");
  });

  it("truncates very large raw with a suffix (guards layout blowup)", () => {
    const big = "x".repeat(500_000);
    const out = sanitizeRawText(big, 1000);
    expect(out.length).toBeLessThan(big.length);
    expect(out.startsWith("x".repeat(1000))).toBe(true);
    expect(out).toContain("以下省略");
    expect(out).toContain("500000");
  });

  it("does not truncate when under the limit", () => {
    expect(sanitizeRawText("short", 1000)).toBe("short");
  });
});
