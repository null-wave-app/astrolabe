import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  DEFAULT_LARGE_FILE_SOFT_WARNING_THRESHOLD_MIB,
  MAX_LARGE_FILE_SOFT_WARNING_THRESHOLD_MIB,
  MIN_LARGE_FILE_SOFT_WARNING_THRESHOLD_MIB,
  getLargeFileSoftWarningThresholdMiB,
  setLargeFileSoftWarningThresholdMiB,
  shouldWarnBeforeOpeningLargeFile,
} from "./largeFilePrefs";

function makeStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key: string) => map.get(key) ?? null,
    key: (index: number) => Array.from(map.keys())[index] ?? null,
    removeItem: (key: string) => map.delete(key),
    setItem: (key: string, value: string) => void map.set(key, String(value)),
  };
}

describe("largeFilePrefs", () => {
  beforeEach(() => {
    vi.stubGlobal("localStorage", makeStorage());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("uses 100 MiB by default", () => {
    expect(getLargeFileSoftWarningThresholdMiB()).toBe(
      DEFAULT_LARGE_FILE_SOFT_WARNING_THRESHOLD_MIB,
    );
  });

  it("persists an in-range soft warning threshold", () => {
    expect(setLargeFileSoftWarningThresholdMiB(250)).toBe(250);
    expect(getLargeFileSoftWarningThresholdMiB()).toBe(250);
  });

  it("accepts both ends of the configurable range", () => {
    setLargeFileSoftWarningThresholdMiB(MIN_LARGE_FILE_SOFT_WARNING_THRESHOLD_MIB);
    expect(getLargeFileSoftWarningThresholdMiB()).toBe(MIN_LARGE_FILE_SOFT_WARNING_THRESHOLD_MIB);
    setLargeFileSoftWarningThresholdMiB(MAX_LARGE_FILE_SOFT_WARNING_THRESHOLD_MIB);
    expect(getLargeFileSoftWarningThresholdMiB()).toBe(MAX_LARGE_FILE_SOFT_WARNING_THRESHOLD_MIB);
  });

  it.each(["not-a-number", "9", "1025", "10.5", "Infinity", ""])(
    "uses the default for a malformed stored value: %s",
    (stored) => {
      localStorage.setItem("gitgui.largeFileSoftWarningThresholdMiB", stored);
      expect(getLargeFileSoftWarningThresholdMiB()).toBe(
        DEFAULT_LARGE_FILE_SOFT_WARNING_THRESHOLD_MIB,
      );
    },
  );

  it("replaces an invalid value passed to the setter with the default", () => {
    expect(setLargeFileSoftWarningThresholdMiB(9)).toBe(
      DEFAULT_LARGE_FILE_SOFT_WARNING_THRESHOLD_MIB,
    );
    expect(getLargeFileSoftWarningThresholdMiB()).toBe(
      DEFAULT_LARGE_FILE_SOFT_WARNING_THRESHOLD_MIB,
    );
  });

  it("works without localStorage", () => {
    vi.unstubAllGlobals();
    expect(() => setLargeFileSoftWarningThresholdMiB(250)).not.toThrow();
    expect(getLargeFileSoftWarningThresholdMiB()).toBe(
      DEFAULT_LARGE_FILE_SOFT_WARNING_THRESHOLD_MIB,
    );
  });

  it("warns at the soft warning threshold and above", () => {
    const thresholdMiB = 100;
    const thresholdBytes = thresholdMiB * 1024 * 1024;

    expect(shouldWarnBeforeOpeningLargeFile(thresholdBytes - 1, thresholdMiB)).toBe(false);
    expect(shouldWarnBeforeOpeningLargeFile(thresholdBytes, thresholdMiB)).toBe(true);
    expect(shouldWarnBeforeOpeningLargeFile(thresholdBytes + 1, thresholdMiB)).toBe(true);
  });
});
