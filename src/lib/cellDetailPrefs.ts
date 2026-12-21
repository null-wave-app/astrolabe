/**
 * スプレッドシート・セル詳細モーダルの表示設定を localStorage に永続化する軽量ヘルパ。
 * diffContentMode.ts / uiScale.ts と同じ形（pure / framework-agnostic）。
 */

/** コンパクト表示のレイアウト（"side" = 旧|新 の2カラム / "inline" = 旧/新 の縦積み）。 */
export type CellDetailLayout = "side" | "inline";

const LAYOUT_KEY = "gitgui.cellDetailLayout";
const DEFAULT_LAYOUT: CellDetailLayout = "side";

const WHITESPACE_KEY = "gitgui.cellDetailShowWhitespace";
const DEFAULT_WHITESPACE = false;

function isLayout(v: unknown): v is CellDetailLayout {
  return v === "side" || v === "inline";
}

export function getCellDetailLayout(): CellDetailLayout {
  if (typeof localStorage !== "undefined") {
    const stored = localStorage.getItem(LAYOUT_KEY);
    if (isLayout(stored)) return stored;
  }
  return DEFAULT_LAYOUT;
}

export function setCellDetailLayout(layout: CellDetailLayout): CellDetailLayout {
  if (typeof localStorage !== "undefined") {
    localStorage.setItem(LAYOUT_KEY, layout);
  }
  return layout;
}

export function getCellDetailShowWhitespace(): boolean {
  if (typeof localStorage !== "undefined") {
    return localStorage.getItem(WHITESPACE_KEY) === "1";
  }
  return DEFAULT_WHITESPACE;
}

export function setCellDetailShowWhitespace(show: boolean): boolean {
  if (typeof localStorage !== "undefined") {
    localStorage.setItem(WHITESPACE_KEY, show ? "1" : "0");
  }
  return show;
}
