/**
 * HTML プレビューの SideBySide スクロール設定を localStorage に永続化する軽量ヘルパ
 * (cellDetailPrefs.ts / diffContentMode.ts と同じ形。pure / framework-agnostic)。
 *
 * 直交する3つの独立設定(排他トグルではない):
 * - scrollLink : 左右スクロールを追従させる(OFF=独立スクロール)。
 * - anchorSync : 連動時にアンカー要素基準で「同じ内容を同じ高さに」揃える
 *                (OFF=単純な割合同期)。scrollLink が OFF のときは無意味。
 * - spacer     : 高さ揃えの詰め物(アンカー区間の高さ差ぶんの薄グレー破線ブロック)を注入する。
 *                scrollLink とは独立に効く(スペーサーだけ ON・連動 OFF も可)。
 */

const SCROLL_LINK_KEY = "gitgui.htmlPreview.scrollLink";
const ANCHOR_SYNC_KEY = "gitgui.htmlPreview.anchorSync";
const SPACER_KEY = "gitgui.htmlPreview.spacer";

// 既定: 連動 ON / 要素で同期 ON / スペーサー OFF(従来の体感に近い)。
const DEFAULT_SCROLL_LINK = true;
const DEFAULT_ANCHOR_SYNC = true;
const DEFAULT_SPACER = false;

function getBool(key: string, fallback: boolean): boolean {
  if (typeof localStorage === "undefined") return fallback;
  const stored = localStorage.getItem(key);
  if (stored === "1") return true;
  if (stored === "0") return false;
  return fallback;
}

function setBool(key: string, value: boolean): boolean {
  if (typeof localStorage !== "undefined") {
    localStorage.setItem(key, value ? "1" : "0");
  }
  return value;
}

export function getScrollLink(): boolean {
  return getBool(SCROLL_LINK_KEY, DEFAULT_SCROLL_LINK);
}
export function setScrollLink(v: boolean): boolean {
  return setBool(SCROLL_LINK_KEY, v);
}

export function getAnchorSync(): boolean {
  return getBool(ANCHOR_SYNC_KEY, DEFAULT_ANCHOR_SYNC);
}
export function setAnchorSync(v: boolean): boolean {
  return setBool(ANCHOR_SYNC_KEY, v);
}

export function getSpacer(): boolean {
  return getBool(SPACER_KEY, DEFAULT_SPACER);
}
export function setSpacer(v: boolean): boolean {
  return setBool(SPACER_KEY, v);
}
