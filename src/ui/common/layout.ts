// パネルレイアウト（react-resizable-panels の永続化）まわりのヘルパ。
//
// v2: 以前のビルドで保存された古いレイアウト（グラフpaneが 0 高さに潰れる等）を
// 破棄するため、useDefaultLayout の id を v2 に更新した。古い v1 キーは
// resetPanelLayout() で prefix 一括削除する。

export const LAYOUT_ID_MAIN = "gitgui.layout.main.v2";
export const LAYOUT_ID_CENTER = "gitgui.layout.center.v2";
/** シェル最外殻: 縦 repo タブ列（left）｜ 既存の sidebar/center Group。 */
export const LAYOUT_ID_SHELL = "gitgui.layout.shell.v1";
/** Main workspace above the persistent integrated-terminal bottom dock. */
export const LAYOUT_ID_DOCK = "gitgui.layout.dock.v1";
/** DetailPane: staging/commit-files 列（左）｜ Monaco diff（右）。 */
export const LAYOUT_ID_DETAIL = "gitgui.layout.detail.v1";
/** CommitFilesView: コミット情報（上）｜ 変更ファイル一覧（下）。 */
export const LAYOUT_ID_COMMIT_DETAIL = "gitgui.layout.commitDetail.v1";
/** StagingView: Unstaged（上）｜ Staged（下）。 */
export const LAYOUT_ID_STAGING = "gitgui.layout.staging.v1";
/** 閲覧モード（Browse）: Explorer ツリー（左）｜ 単一ファイルビューア（右）。 */
export const LAYOUT_ID_BROWSE = "gitgui.layout.browse.v1";
/** Explorer/Viewer above its persistent terminal dock. */
export const LAYOUT_ID_BROWSE_DOCK = "gitgui.layout.browseDock.v1";
/** Ctrl+P クイックオープン: 候補一覧（左）｜ ファイルプレビュー（右）。 */
export const LAYOUT_ID_QUICK_OPEN = "gitgui.layout.quickOpen.v1";
/** Ctrl+Shift+F ファイル内容検索: ヒット一覧（左）｜ ファイルプレビュー（右）。 */
export const LAYOUT_ID_SEARCH_IN_FILES = "gitgui.layout.searchInFiles.v1";

/** react-resizable-panels が localStorage に使う共通プレフィクス（dist 実装準拠）。 */
const RRP_PREFIX = "react-resizable-panels:";

/** 保存済みパネルレイアウトを全消去して再読み込みし、既定分割に戻す。 */
export function resetPanelLayout(): void {
  if (typeof localStorage !== "undefined") {
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(RRP_PREFIX)) keys.push(k);
    }
    for (const k of keys) localStorage.removeItem(k);
    // The terminal drawer remembers its last non-collapsed pixel height separately so closing
    // it never overwrites the value with zero. Reset it together with panel layouts.
    localStorage.removeItem("gitgui.terminalDrawerHeight");
  }
  if (typeof location !== "undefined") location.reload();
}
