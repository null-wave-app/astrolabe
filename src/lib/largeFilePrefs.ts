/**
 * User-configurable threshold for warning before opening a large file in an
 * internal viewer. This is deliberately a soft warning preference: it does
 * not change the non-bypassable safety limits used when files are read.
 */

const LARGE_FILE_SOFT_WARNING_THRESHOLD_MIB_KEY =
  "gitgui.largeFileSoftWarningThresholdMiB";

export const DEFAULT_LARGE_FILE_SOFT_WARNING_THRESHOLD_MIB = 100;
export const MIN_LARGE_FILE_SOFT_WARNING_THRESHOLD_MIB = 10;
export const MAX_LARGE_FILE_SOFT_WARNING_THRESHOLD_MIB = 1024;

function isValidSoftWarningThresholdMiB(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= MIN_LARGE_FILE_SOFT_WARNING_THRESHOLD_MIB &&
    value <= MAX_LARGE_FILE_SOFT_WARNING_THRESHOLD_MIB
  );
}

/** Returns the persisted soft warning threshold, or the safe default. */
export function getLargeFileSoftWarningThresholdMiB(): number {
  if (typeof localStorage === "undefined") {
    return DEFAULT_LARGE_FILE_SOFT_WARNING_THRESHOLD_MIB;
  }

  const stored = localStorage.getItem(LARGE_FILE_SOFT_WARNING_THRESHOLD_MIB_KEY);
  if (stored === null) return DEFAULT_LARGE_FILE_SOFT_WARNING_THRESHOLD_MIB;

  const value = Number(stored);
  return isValidSoftWarningThresholdMiB(value)
    ? value
    : DEFAULT_LARGE_FILE_SOFT_WARNING_THRESHOLD_MIB;
}

/**
 * Persists a soft warning threshold. Invalid values fall back to the default
 * rather than being stored, so a later read is always within the UI range.
 */
export function setLargeFileSoftWarningThresholdMiB(value: number): number {
  const normalized = isValidSoftWarningThresholdMiB(value)
    ? value
    : DEFAULT_LARGE_FILE_SOFT_WARNING_THRESHOLD_MIB;

  if (typeof localStorage !== "undefined") {
    localStorage.setItem(LARGE_FILE_SOFT_WARNING_THRESHOLD_MIB_KEY, String(normalized));
  }
  return normalized;
}

/** Returns whether a file should show the configurable large-file warning. */
export function shouldWarnBeforeOpeningLargeFile(
  sizeBytes: number,
  thresholdMiB: number,
): boolean {
  return sizeBytes >= thresholdMiB * 1024 * 1024;
}
