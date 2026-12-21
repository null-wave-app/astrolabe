/**
 * リポジトリタブの配置設定（"top" | "left"）を localStorage に永続化する軽量ヘルパ。
 * uiScale.ts と同じ形（pure / framework-agnostic）。
 */

export type RepoTabsPosition = "top" | "left";

const STORAGE_KEY = "gitgui.repoTabsPosition";
const DEFAULT_POSITION: RepoTabsPosition = "top";

function isValid(v: unknown): v is RepoTabsPosition {
  return v === "top" || v === "left";
}

export function getRepoTabsPosition(): RepoTabsPosition {
  if (typeof localStorage !== "undefined") {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (isValid(stored)) return stored;
  }
  return DEFAULT_POSITION;
}

export function setRepoTabsPosition(position: RepoTabsPosition): RepoTabsPosition {
  if (typeof localStorage !== "undefined") {
    localStorage.setItem(STORAGE_KEY, position);
  }
  return position;
}
