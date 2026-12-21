// 閲覧ファイルの移動履歴（マウスの戻る/進む）。純関数だけを置く。

/** 履歴 1 件。`line` は離れたときのカーソル行（1 始まり、未記録は null）。 */
export interface BrowseHistoryEntry {
  path: string;
  line: number | null;
}

export interface BrowseHistoryState {
  entries: BrowseHistoryEntry[];
  /** 現在位置。空なら -1。 */
  index: number;
}

export const EMPTY_BROWSE_HISTORY: BrowseHistoryState = { entries: [], index: -1 };

/** 履歴の最大件数（古いものから捨てる）。 */
const MAX_ENTRIES = 100;

/**
 * ファイルを開いたときに履歴へ積む。
 *
 * ブラウザの履歴と同じ挙動にする:
 * - 戻ってから別のファイルを開いたら、それ以降（進む側）は捨てる。
 * - 同じファイルを連続で開いた場合は積まない（戻るのに何度も押す羽目になるため）。
 *   ただしカーソル行の記録は保持する。
 */
export function pushHistory(
  state: BrowseHistoryState,
  path: string,
): BrowseHistoryState {
  const current = state.entries[state.index];
  if (current?.path === path) return state;

  // 進む側を切り捨ててから追加する。
  const kept = state.entries.slice(0, state.index + 1);
  kept.push({ path, line: null });

  // 上限を超えたら先頭から捨てる（index も同じ数だけ前へずらす）。
  const overflow = Math.max(0, kept.length - MAX_ENTRIES);
  const entries = overflow > 0 ? kept.slice(overflow) : kept;
  return { entries, index: entries.length - 1 };
}

/**
 * 戻る/進む。`delta` は -1 / +1。端に着いていたら state をそのまま返す
 * （何も起きないことで「これ以上戻れない」を表す）。
 */
export function navigateHistory(state: BrowseHistoryState, delta: number): BrowseHistoryState {
  if (state.entries.length === 0) return state;
  const next = state.index + delta;
  if (next < 0 || next >= state.entries.length) return state;
  return { entries: state.entries, index: next };
}

/**
 * 指定パスのエントリにカーソル行を記録する（現在位置のみ対象）。
 * 戻ってきたときに元の行へ復帰させるために使う。
 */
export function recordCursor(
  state: BrowseHistoryState,
  path: string,
  line: number | null,
): BrowseHistoryState {
  const current = state.entries[state.index];
  if (!current || current.path !== path) return state;
  if (current.line === line) return state;
  const entries = state.entries.slice();
  entries[state.index] = { path, line };
  return { entries, index: state.index };
}

/** 現在のエントリ（無ければ null）。 */
export function currentEntry(state: BrowseHistoryState): BrowseHistoryEntry | null {
  return state.entries[state.index] ?? null;
}

/** 戻れるか / 進めるか（ボタンの活性やヒント表示用）。 */
export function canGoBack(state: BrowseHistoryState): boolean {
  return state.index > 0;
}
export function canGoForward(state: BrowseHistoryState): boolean {
  return state.index >= 0 && state.index < state.entries.length - 1;
}
