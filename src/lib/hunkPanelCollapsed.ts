/**
 * Hunk 単位ステージングパネルの折りたたみ状態を localStorage に永続化する軽量ヘルパ。
 * diffContentMode.ts / repoTabsPosition.ts と同じ形（pure / framework-agnostic）。
 *
 * 既定は「畳む」(true)。hunk 一覧が Monaco のコード表示を縦に押しやり、コードが
 * 数行しか見えなくなる不満への既定回避。展開状態はユーザーが明示的に開いたときだけ。
 */

const STORAGE_KEY = "gitgui.hunkPanelCollapsed";
const DEFAULT_COLLAPSED = true;

export function getHunkPanelCollapsed(): boolean {
  if (typeof localStorage !== "undefined") {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored === "0") return false;
    if (stored === "1") return true;
  }
  return DEFAULT_COLLAPSED;
}

export function setHunkPanelCollapsed(collapsed: boolean): boolean {
  if (typeof localStorage !== "undefined") {
    try {
      localStorage.setItem(STORAGE_KEY, collapsed ? "1" : "0");
    } catch {
      // localStorage が使えない/満杯でも致命ではないので握りつぶす。
    }
  }
  return collapsed;
}
