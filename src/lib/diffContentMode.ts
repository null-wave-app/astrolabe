/**
 * 差分ツールバーの表示モード（"diff" = 差分 | "full" = 全文）を localStorage に永続化する
 * 軽量ヘルパ。repoTabsPosition.ts / uiScale.ts と同じ形（pure / framework-agnostic）。
 */

export type DiffContentMode = "diff" | "full";

const STORAGE_KEY = "gitgui.diffContentMode";
const DEFAULT_MODE: DiffContentMode = "diff";

function isValid(v: unknown): v is DiffContentMode {
  return v === "diff" || v === "full";
}

export function getDiffContentMode(): DiffContentMode {
  if (typeof localStorage !== "undefined") {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (isValid(stored)) return stored;
  }
  return DEFAULT_MODE;
}

export function setDiffContentMode(mode: DiffContentMode): DiffContentMode {
  if (typeof localStorage !== "undefined") {
    localStorage.setItem(STORAGE_KEY, mode);
  }
  return mode;
}
