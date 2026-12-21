import { describe, expect, it } from "vitest";

import { formatDuration, formatLogTime, isFailedEntry } from "./logFormat";

describe("formatDuration", () => {
  it("shows sub-second durations in ms", () => {
    expect(formatDuration(0)).toBe("0ms");
    expect(formatDuration(999)).toBe("999ms");
    expect(formatDuration(123)).toBe("123ms");
  });

  it("shows >= 1s durations in seconds with 1 decimal", () => {
    expect(formatDuration(1000)).toBe("1.0s");
    expect(formatDuration(1234)).toBe("1.2s");
    expect(formatDuration(59900)).toBe("59.9s");
  });

  it("rounds ms to the nearest integer", () => {
    expect(formatDuration(12.4)).toBe("12ms");
    expect(formatDuration(12.6)).toBe("13ms");
  });

  it("guards against invalid input", () => {
    expect(formatDuration(-1)).toBe("-");
    expect(formatDuration(NaN)).toBe("-");
  });
});

describe("formatLogTime", () => {
  it("shows HH:MM:SS for same-day timestamps", () => {
    const now = new Date(2026, 6, 12, 15, 0, 0);
    const t = new Date(2026, 6, 12, 9, 5, 3).getTime();
    expect(formatLogTime(t, now)).toBe("09:05:03");
  });

  it("prefixes MM/DD for other days", () => {
    const now = new Date(2026, 6, 12, 15, 0, 0);
    const t = new Date(2026, 6, 10, 23, 59, 8).getTime();
    expect(formatLogTime(t, now)).toBe("07/10 23:59:08");
  });

  it("guards against invalid input", () => {
    expect(formatLogTime(NaN)).toBe("-");
  });
});

describe("isFailedEntry", () => {
  it("treats a non-zero exitCode as failed", () => {
    expect(isFailedEntry({ success: true, exitCode: 1 })).toBe(true);
    expect(isFailedEntry({ success: false, exitCode: 128 })).toBe(true);
  });

  it("treats a zero exitCode as success regardless of the success flag", () => {
    expect(isFailedEntry({ success: false, exitCode: 0 })).toBe(false);
    expect(isFailedEntry({ success: true, exitCode: 0 })).toBe(false);
  });

  it("falls back to the success flag when exitCode is absent", () => {
    expect(isFailedEntry({ success: false })).toBe(true);
    expect(isFailedEntry({ success: true })).toBe(false);
    expect(isFailedEntry({ success: false, exitCode: null })).toBe(true);
  });
});
