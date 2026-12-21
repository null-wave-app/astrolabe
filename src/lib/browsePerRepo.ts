import { EMPTY_BROWSE_HISTORY, type BrowseHistoryState } from "./browseHistory";
import { pathKey } from "./path";

// 閲覧モードの状態を「リポジトリごと」に保持する仕組み。
//
// 閲覧中のファイル・移動履歴・ツリーの展開状態はどれもリポジトリ相対パスの集合なので、
// リポジトリを切り替えたときに引き継ぐと別リポジトリのパスを開いてしまう。
// かといって破棄すると repoA ↔ repoB を往復するたびに開き直しになる。
// そこで「切り替える瞬間に今の状態を退避し、行き先の状態を復帰する」形にする。
//
// ストア側の各フィールドは常に**アクティブなリポジトリの状態**を指し続けるので、
// 参照側（Explorer / Viewer / 履歴）は per-repo を意識しなくてよい。

/** 1 リポジトリぶんの閲覧状態。 */
export interface BrowseRepoState {
  /** ビューアが開いているファイル（リポジトリ相対）。 */
  selectedPath: string | null;
  /** マウスの戻る/進む用の移動履歴。 */
  history: BrowseHistoryState;
  /** Explorer ツリーの展開状態（フォルダ単体）。 */
  treeSelf: Map<string, boolean>;
  /** Explorer ツリーの展開状態（サブツリー既定）。 */
  treeCascade: Map<string, boolean>;
}

/** 何も開いていない状態。 */
export function emptyBrowseRepoState(): BrowseRepoState {
  return {
    selectedPath: null,
    history: EMPTY_BROWSE_HISTORY,
    treeSelf: new Map(),
    treeCascade: new Map(),
  };
}

/**
 * リポジトリ切替時の状態入れ替え。
 *
 * `fromRepo` の状態として `current` を退避し、`toRepo` に保存済みの状態を返す
 * （無ければ空）。同じリポジトリへの切替（パスが同一）なら何も動かさない
 * ＝ 同じタブを選び直しただけで閲覧位置が失われないようにする。
 *
 * キーは `pathKey` で正規化する（`/` と `\` の差や大小差で別リポジトリ扱いに
 * ならないようにする。タブ重複判定と同じ基準）。
 */
export function swapBrowseState(
  byRepo: Readonly<Record<string, BrowseRepoState>>,
  fromRepo: string | null,
  current: BrowseRepoState,
  toRepo: string | null,
): { byRepo: Record<string, BrowseRepoState>; next: BrowseRepoState } {
  const fromKey = pathKey(fromRepo);
  const toKey = pathKey(toRepo);

  // 同じリポジトリなら退避も復帰もしない（現在の状態をそのまま使い続ける）。
  if (fromKey !== "" && fromKey === toKey) {
    return { byRepo: { ...byRepo }, next: current };
  }

  const nextByRepo: Record<string, BrowseRepoState> = { ...byRepo };
  // 退避（リポジトリ未オープンからの切替では退避先が無いので飛ばす）。
  if (fromKey !== "") nextByRepo[fromKey] = current;

  const next = (toKey !== "" ? nextByRepo[toKey] : undefined) ?? emptyBrowseRepoState();
  return { byRepo: nextByRepo, next };
}

/** リポジトリを閉じた（タブを消した）ときに、その保存分を捨てる。 */
export function dropBrowseState(
  byRepo: Readonly<Record<string, BrowseRepoState>>,
  repo: string | null,
): Record<string, BrowseRepoState> {
  const key = pathKey(repo);
  if (key === "") return { ...byRepo };
  const next = { ...byRepo };
  delete next[key];
  return next;
}
