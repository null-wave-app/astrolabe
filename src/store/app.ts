import { tabKind, tabPath, tabState } from "../lib/workspaceTab";
import { create } from "zustand";
import type { ISelection } from "monaco-editor";

import type { GitError } from "../domain/errors";
import type { CloneProgress } from "../domain/clone";
import { basename, pathKey, samePath } from "../lib/path";
import {
  currentEntry,
  EMPTY_BROWSE_HISTORY,
  navigateHistory,
  pushHistory,
  recordCursor,
  type BrowseHistoryState,
} from "../lib/browseHistory";
import {
  dropBrowseState,
  swapBrowseState,
  type BrowseRepoState,
} from "../lib/browsePerRepo";
import {
  collapseAll as collapseAllBrowseTree,
  expandAll as expandAllBrowseTree,
  toggleDir as toggleBrowseTreeDir,
  toggleDirRecursive as toggleBrowseTreeDirRecursive,
} from "../ui/browse/browseTree";
import {
  getRestoreTabsOnStartup,
  getSavedRepoTabs,
  setRestoreTabsOnStartup as persistRestoreTabsOnStartup,
  saveRepoTabs,
} from "../lib/repoTabsPersistence";
import { getRecentRepos } from "./recentRepos";
import { getUiScale, setUiScale as persistUiScale } from "../lib/uiScale";
import {
  getRepoTabsPosition,
  setRepoTabsPosition as persistRepoTabsPosition,
  type RepoTabsPosition,
} from "../lib/repoTabsPosition";
import { getTerminalShell, setTerminalShell as persistTerminalShell } from "../lib/terminalShell";
import {
  getTerminalPresentation,
  setTerminalPresentation as persistTerminalPresentation,
  type TerminalPresentation,
} from "../lib/terminalPresentation";
import {
  getLargeFileSoftWarningThresholdMiB,
  setLargeFileSoftWarningThresholdMiB as persistLargeFileSoftWarningThresholdMiB,
} from "../lib/largeFilePrefs";
import {
  getTabGroups,
  setTabGroups as persistTabGroups,
  getTabGroupAssignments,
  setTabGroupAssignments as persistTabGroupAssignments,
  newGroupId,
  nextColorIndex,
  insertRepoTabWithGroup,
  normalizeTabGroupAssignmentsForPaths,
  reconcileTabGroupAssignments,
  moveItem,
  type TabGroup,
} from "../lib/tabGroups";
import {
  getDiffContentMode,
  setDiffContentMode as persistDiffContentMode,
  type DiffContentMode,
} from "../lib/diffContentMode";
import {
  getCellDetailLayout,
  setCellDetailLayout as persistCellDetailLayout,
  getCellDetailShowWhitespace,
  setCellDetailShowWhitespace as persistCellDetailShowWhitespace,
  type CellDetailLayout,
} from "../lib/cellDetailPrefs";
import {
  getBranchMenuShowMergeToOne,
  setBranchMenuShowMergeToOne as persistShowMergeToOne,
  getBranchMenuShowFanout,
  setBranchMenuShowFanout as persistShowFanout,
} from "../lib/branchMenuPrefs";
import {
  getTermLevel,
  setTermLevel as persistTermLevel,
  getTermCustomBase,
  setTermCustomBase as persistTermCustomBase,
  getTermCustom,
  setTermCustom as persistTermCustom,
} from "../lib/terminologyPrefs";
import type { TermCustomBase, TermLevel } from "../lib/terms";

/** 「戻せる操作リスト」の1エントリ。paths を git checkout -m で戻せる。description は表示用。 */
export interface ConflictUndoEntry {
  paths: string[];
  /** 表示用の説明（例: "text.txt を feature/x で解決" / "3ファイルを 両方 で解決"） */
  description: string;
}

export type { RepoTabsPosition, DiffContentMode, CellDetailLayout, TermLevel, TermCustomBase };
export type { TabGroup };

/** タブの並び替え方式。"path" = フルパス順 / "name" = リポジトリ名（basename）順。 */
export type RepoTabSortMode = "path" | "name";

/** インライン(unified) ↔ サイドバイサイド。MonacoDiffSurface.setSideBySide にそのまま渡す。 */
export type DiffViewMode = "inline" | "sideBySide";

/** コミットグラフの ref 絞り込み（設計メモ §3.2）。スコープが小さい順に head < local < all。
 * 既定はローカルブランチ (local)。 */
export type RefFilterMode = "head" | "local" | "all";

/** 中央エリアの表示モード（サイドバー上部の WORKSPACE トグル）。
 * - commit: detail/staging ペインのみ（グラフ非表示）
 * - tree:   グラフのみ（detail 非表示）
 * - both:   両方（分割・既定）
 * ペイン最大化（item 4）もこの状態で表現する（tree=グラフ最大化 / commit=detail最大化）。 */
export type CenterView = "commit" | "tree" | "both";

/**
 * グラフ上で今選択されているもの。
 * - "wip": 先頭の合成ノード「未コミット (WIP)」。detail ペインは staging UI を出す。
 * - "commit": 実コミット。detail ペインはそのコミットの変更ファイル + diff を出す。
 */
export type GraphSelection = { kind: "wip" } | { kind: "commit"; id: string };

/** detail ペインが今どのファイルを表示すべきかの文脈。 */
export type SelectedFileSource =
  | { kind: "commit"; commitId: string }
  | { kind: "staged" }
  | { kind: "unstaged" }
  | { kind: "conflicted" };

/** ブランチ差分ビューアーのファイル一覧の表示モード（ツリー / フラット一覧）。 */
export type BranchDiffListMode = "tree" | "flat";
/** ブランチ差分ビューアーのエディタ領域の表示モード（選択ファイルのみ / 一致ファイル全部）。 */
export type BranchDiffEditorMode = "selected" | "allMatching";
/** 実際に diff を走らせている確定済みの比較指定（比較開始で draft からコピーされる）。 */
export interface BranchDiffApplied {
  source: string;
  target: string;
  /** true = 3-dot（merge-base 基準） / false = 2-dot（直接比較）。 */
  mergeBase: boolean;
  /** この比較をマージコミットから開いた場合、その解消差分を取得する対象。 */
  remergeCommit?: string;
}

/** リポジトリごとに退避するブランチ差分の作業状態。表示モードは全Repo共通なので含めない。 */
export interface BranchDiffRepoState {
  source: string | null;
  target: string | null;
  applied: BranchDiffApplied | null;
  mergeBase: boolean;
  selectedPath: string | null;
  fileFilter: string;
  /** ファイル一覧から除外する部分一致クエリ。 */
  fileExclude?: string;
  scrollTop: number;
}

export const EMPTY_BRANCH_DIFF_REPO_STATE: BranchDiffRepoState = {
  source: null,
  target: null,
  applied: null,
  mergeBase: false,
  selectedPath: null,
  fileFilter: "",
  fileExclude: "",
  scrollTop: 0,
};

interface BranchDiffActiveState {
  branchDiffSource: string | null;
  branchDiffTarget: string | null;
  branchDiffApplied: BranchDiffApplied | null;
  branchDiffMergeBase: boolean;
  branchDiffSelectedPath: string | null;
  branchDiffFileFilter: string;
  branchDiffFileExclude: string;
  branchDiffScrollTop: number;
}

function saveBranchDiffState(state: BranchDiffActiveState): BranchDiffRepoState {
  return {
    source: state.branchDiffSource,
    target: state.branchDiffTarget,
    applied: state.branchDiffApplied,
    mergeBase: state.branchDiffMergeBase,
    selectedPath: state.branchDiffSelectedPath,
    fileFilter: state.branchDiffFileFilter,
    fileExclude: state.branchDiffFileExclude,
    scrollTop: state.branchDiffScrollTop,
  };
}

function restoreBranchDiffState(state: BranchDiffRepoState): BranchDiffActiveState {
  return {
    branchDiffSource: state.source,
    branchDiffTarget: state.target,
    branchDiffApplied: state.applied,
    branchDiffMergeBase: state.mergeBase,
    branchDiffSelectedPath: state.selectedPath,
    branchDiffFileFilter: state.fileFilter,
    branchDiffFileExclude: state.fileExclude ?? "",
    branchDiffScrollTop: state.scrollTop,
  };
}

function findBranchDiffRepoKey(
  byRepo: Record<string, BranchDiffRepoState>,
  repo: string | null,
): string | undefined {
  const key = pathKey(repo);
  if (key === "") return undefined;
  return Object.keys(byRepo).find((savedRepo) => pathKey(savedRepo) === key);
}

/** Repo切替時に現在の差分作業状態を退避し、切替先の状態を復元する。 */
export function swapBranchDiffState(
  byRepo: Record<string, BranchDiffRepoState>,
  currentRepo: string | null,
  current: BranchDiffRepoState,
  nextRepo: string | null,
): { byRepo: Record<string, BranchDiffRepoState>; next: BranchDiffRepoState } {
  const currentKey = pathKey(currentRepo);
  const nextKey = pathKey(nextRepo);
  if (currentRepo === nextRepo || (currentKey !== "" && currentKey === nextKey)) {
    return { byRepo, next: current };
  }
  const nextByRepo = { ...byRepo };
  if (currentRepo && currentKey !== "") {
    const savedCurrentRepo = findBranchDiffRepoKey(nextByRepo, currentRepo);
    if (savedCurrentRepo && savedCurrentRepo !== currentRepo) delete nextByRepo[savedCurrentRepo];
    nextByRepo[currentRepo] = current;
  }
  const savedNextRepo = findBranchDiffRepoKey(nextByRepo, nextRepo);
  return {
    byRepo: nextByRepo,
    next: savedNextRepo ? nextByRepo[savedNextRepo] : EMPTY_BRANCH_DIFF_REPO_STATE,
  };
}

/** openBranchDiff の起動オプション。source/target を prefill し、run=true で即座に比較を確定する。 */
export interface OpenBranchDiffOptions {
  source?: string;
  target?: string;
  remergeCommit?: string;
  run?: boolean;
}

interface AppState {
  /** 現在開いているリポジトリの絶対パス。null = 未オープン */
  localTab: string | null;
  repoPath: string | null;
  /** 楽観的に選択されたRepoがバックエンドで開かれるまで、古いRepoの画面を隠す。 */
  repoTransitionPath: string | null;
  /** タブに並ぶリポジトリ（開いた順＝挿入順で安定。選択で並べ替えない。ドラッグ/ソートで
   * 明示的に並べ替えられ、その順序は localStorage に永続化される）。 */
  repoTabs: string[];
  /** リポジトリタブのグループ（順序＝配列順）。localStorage 永続。 */
  tabGroups: TabGroup[];
  /** 各 repo タブ（repoPath）→ 所属グループ id。未割当＝ungrouped。localStorage 永続。 */
  tabGroupAssignments: Record<string, string>;
  /** 設定: 起動時に前回のリポジトリタブを復元するか（localStorage 永続、既定 true）。 */
  restoreTabsOnStartup: boolean;
  /** グラフ選択（WIP か実コミット）。既定は WIP（先頭ノード）。 */
  graphSelection: GraphSelection;
  /** 「このコミットまでグラフをスクロールして見せる」オンデマンド信号。revealCommit で
   * インクリメントされる。同じコミット id を二度 reveal しても値が変わるので、グラフ側の
   * effect が確実に再発火する（値が変わらないと同一 id への再 reveal に反応できない）。 */
  graphRevealNonce: number;
  /** revealCommit が「これから locate する」対象のコミット id。graphSelection とは別に持つ
   * ことで、reveal はロケート（page-in + スクロール）が完了するまで選択（＝ diff 読み込み）
   * を一切トリガーしない。グラフ側が対象を見つけて初めて selectCommit を呼び、選択は
   * ちょうど一度だけ・実際に存在するコミットに対して発生する。null = reveal 未実行/解決済み。 */
  graphRevealTarget: string | null;
  selectedFilePath: string | null;
  selectedFileSource: SelectedFileSource | null;
  diffViewMode: DiffViewMode;
  /** Monaco の trim-whitespace 無視（§4 whitespace クイック）。 */
  ignoreWhitespace: boolean;
  /** 差分ツールバーの [差分 | 全文] トグル。"diff" = 変更箇所のみの差分表示（既定）、
   * "full" = 変更後（modified）側の全文を読み取り専用で表示。
   * 差分自体は Monaco 標準の hunk 単位描画。より粒度の細かい hunk 単位ステージング
   * （git add -p 相当）は別機能として将来検討（backend の `git apply --cached` が必要）。
   * ここでは表示切り替えのみを扱う。 */
  diffContentMode: DiffContentMode;
  /** 構文ハイライト言語オーバーライド。空文字 or "auto" = 拡張子から判定（既定）、
   * それ以外は Monaco の language id を強制（例 "csharp"）。差分・閲覧ファイルビュー共用。
   * 非永続（起動ごとに空＝auto）。空文字表現なので入力を全消ししても "auto" が割り込まない。 */
  diffLanguage: string;
  /** スプレッドシート・セル詳細モーダルのコンパクト表示レイアウト（localStorage 永続）。 */
  cellDetailLayout: CellDetailLayout;
  /** セル詳細「エディタで見る」(Monaco) の空白/改行可視化（既定 OFF、localStorage 永続）。 */
  cellDetailShowWhitespace: boolean;
  refFilterMode: RefFilterMode;
  centerView: CenterView;
  /** 閲覧モード（Browse / View mode）が有効か。true の間は中央エリアが履歴/コミットの
   * 代わりに Explorer ツリー + 単一ファイルビューアを出す（centerView とは独立した最上位軸）。 */
  browseMode: boolean;
  /** 閲覧モードのビューアが今表示している作業ツリー相対パス。null = 未選択。 */
  browseSelectedPath: string | null;
  /** ビューアへのフォーカス要求カウンタ。増えたらビューア側が focus する（値自体に意味は無い）。 */
  viewerFocusRequest: number;
  /** 閲覧ファイルの移動履歴（マウスの戻る/進む用）。ロジックは lib/browseHistory.ts。
   * ここは**アクティブなリポジトリの分**。切替時に browseStateByRepo と入れ替える。 */
  browseHistory: BrowseHistoryState;
  /** リポジトリごとに退避した閲覧状態（開いているファイル / 履歴 / ツリー展開）。
   * repoA ↔ repoB を往復しても、それぞれの閲覧位置が残るようにするための保管庫。
   * 非永続（起動ごとに空）。ロジックは lib/browsePerRepo.ts。 */
  browseStateByRepo: Record<string, BrowseRepoState>;
  /** ファイル内容検索パレット（Ctrl+Shift+F）が開いているか。 */
  searchInFilesOpen: boolean;
  /**
   * ビューアで開いた直後にジャンプしたい行（1 始まり）。ファイル内容検索のヒットを
   * 選んだときに立て、ビューアが実際にジャンプしたら null に戻す（消費型）。
   */
  pendingViewerLine: number | null;
  /** 閲覧モード Explorer ツリーの展開状態（フォルダ単体の明示開閉。通常クリック由来）。
   * ツリーは子を遅延取得するため展開状態を各ノードの useState に閉じ込めず、Alt 再帰トグルや
   * 全展開/全折りたたみを 1 か所から駆動できるようここへ集約する。判定ロジックは browseTree.ts。 */
  browseTreeSelf: Map<string, boolean>;
  /** Explorer で「今開いているファイル」を出すよう要求した回数（増えたら Explorer が
   * 祖先を展開してその行までスクロールする）。 */
  browseRevealRequest: number;
  /** Explorer ツリーの除外フィルタ（空白/カンマ区切りの部分一致。空なら除外なし）。 */
  browseExclude: string;
  /** Explorer ツリーの包含フィルタ（空白/カンマ区切りの全語を含むファイルだけ表示）。 */
  browseInclude: string;
  /** 閲覧モード Explorer ツリーの展開状態（サブツリー既定の開閉。Alt+クリック / 全展開・全折りたたみ由来）。
   * 空文字キー（ルート）は「全展開」を表す。browseTree.ts の isDirOpen が self とこれを合成する。 */
  browseTreeCascade: Map<string, boolean>;
  /** Ctrl+P クイックオープンパレットが開いているか。 */
  quickOpenOpen: boolean;
  /** 「リポジトリを開く」モーダルが開いているか（Ctrl+O / タブバーの + から開く）。
   * RepoTabBar のローカル state だったが、Ctrl+O で開けるようにストアへ上げた。 */
  repoOpenModalOpen: boolean;
  /** リポジトリタブの左右切替要求（Ctrl+PageUp/Down、Alt+[ / Alt+]）。
   * 実際の切替は openRepo を伴うので RepoTabBar が受けて実行する。nonce は
   * 同じ delta を連続で押しても effect が再発火するようにするためのもの。 */
  repoTabCycleRequest: { nonce: number; delta: number };
  /** 「リポジトリを開く」モーダル内のタブ切替要求（開く / クローン / 新規作成）。 */
  repoOpenTabCycleRequest: { nonce: number; delta: number };
  uiScale: number;
  /** リポジトリタブの配置。多数のリポジトリを開く運用向けに "left"（縦の帯）も選べる。既定 "top"。 */
  repoTabsPosition: RepoTabsPosition;
  /** 埋め込みターミナルのシェル（"cmd" | "bash" | "powershell" | "sh"）。localStorage 永続。 */
  terminalShell: string;
  terminalPresentation: TerminalPresentation;
  /** 内部Viewerで大容量ファイルを開く前に確認するsoft warning閾値（MiB）。 */
  largeFileSoftWarningThresholdMiB: number;
  /** 用語エンジン（lib/terms.ts）の表示レベル。既定「やさしい」。localStorage 永続。 */
  termLevel: TermLevel;
  /** level==="custom" のとき、上書きの無い用語が使うフォールバック（やさしい/Git用語）。 */
  termCustomBase: TermCustomBase;
  /** カスタム用語の上書き（id → 表示文字列）。localStorage 永続。 */
  termCustom: Record<string, string>;
  /** 差分拡大モーダル（Alt+M / 拡大ボタン）が開いているか。 */
  diffModalOpen: boolean;
  /** コミットグラフ拡大モーダル（拡大ボタン）が開いているか。 */
  graphModalOpen: boolean;
  /** ステージング（Unstaged/Staged）拡大モーダル（拡大ボタン）が開いているか。 */
  stagingModalOpen: boolean;
  /** 軽量ファイル編集モーダル（unstaged ファイル右クリック → 編集）が開いているか。 */
  editFileOpen: boolean;
  /** 編集モーダルが対象とする作業ツリー上のファイルパス。null なら未オープン。 */
  editFilePath: string | null;
  editFileSelection: ISelection | null;
  /** ファイル履歴モーダル（ファイル行右クリック → 「このファイルの履歴」）が対象とする
   * パス。null なら未オープン（モーダル自体は open/close ではなくこの値の有無で表示判定）。 */
  fileHistoryPath: string | null;
  /** ブランチ履歴モーダル（ブランチ行右クリック → 「このブランチの履歴を見る」）が対象と
   * するブランチ名。null なら未オープン（fileHistoryPath と同じく値の有無で表示判定）。 */
  branchHistoryRef: string | null;
  /** fan-out 逆マージダイアログ（ブランチ行右クリック → 「複数ブランチへマージ (fan-out)…」）
   * の source ブランチ名。null なら未オープン（branchHistoryRef と同じく値の有無で表示判定）。 */
  fanoutSource: string | null;
  /** 直近に発生した GitError（§17 翻訳層）。UI 側でモーダル/アラート表示に使う */
  lastError: GitError | null;
  /** 埋め込みコマンドログ / git 実行パネル（§12 P2a、"terminal"）が開いているか。 */
  terminalOpen: boolean;
  /** ブランチ切替（通常/競合解決/merge abort 経由）が進行中か。作業ツリーの表示・編集保護に使う。 */
  branchSwitching: boolean;
  /** 同時に開始された切替も安全に追跡する内部カウンタ。 */
  branchSwitchingCount: number;
  /** リポジトリ設定モーダル（グラフ header の ⚙、per-repo config/remote の「curated few +
   * 逃げ道」モーダル。RepoSettingsModal 参照）が開いているか。 */
  repoSettingsOpen: boolean;

  // ── クローン進捗セッション（RepoOpenModal のクローンタブ、§1 バグ2 対応）────
  // モーダル（CloneTab）のローカル state ではなくここに持たせることで、モーダルを
  // 閉じて（＝ CloneTab がアンマウントされて）も背後の clone_with_progress は継続でき、
  // 再度クローンタブを開いた時にここから読み直して進捗を再表示（reattach）できる。
  // 実際の Channel ハンドリング（RepoOpenModal.tsx の runCloneSession）はコンポーネント
  // ライフサイクルに縛られないモジュール関数が行い、ここへ書き込むだけにする。
  /** クローン実行中か。true の間はモーダルを閉じても背後で継続する。 */
  cloneRunning: boolean;
  /** キャンセルボタン押下〜Done 受信までの間 true（連打防止・表示用）。 */
  cloneCancelling: boolean;
  cloneProgress: CloneProgress | null;
  cloneLogLines: string[];
  /** 直近のクローンが失敗した場合のメッセージ。成功 or 実行中は null。 */
  cloneErrorMessage: string | null;
  /** 開始時刻（Date.now()）。モーダル再マウント後も経過秒数を正しく復元するために使う。 */
  cloneStartedAt: number | null;
  cloneDestinationPath: string | null;

  /** 新しいクローンセッションを開始（既存の進捗/ログ/エラーをクリア）。 */
  startCloneSession: (destinationPath: string) => void;
  setCloneProgress: (progress: CloneProgress) => void;
  appendCloneLog: (line: string) => void;
  setCloneCancelling: (value: boolean) => void;
  setCloneErrorMessage: (message: string | null) => void;
  /** Done 受信（成功/失敗いずれか）を確定する。 */
  finishCloneSession: (outcome: { success: boolean; message?: string }) => void;

  // ── ブランチ差分ビューアー（BranchDiffModal）──────────────────────
  // すべてストアに持たせることで「閉じても状態が消えない（キャッシュ）」を実現する。
  // モーダルを閉じる/バックドロップクリックしても以下は一切クリアしない（再オープンで
  // 直前の選択・確定結果・選択ファイル・トグルがそのまま復元される）。クリアは
  // 明示的な clearBranchDiff（[クリア]ボタン）のみ。
  /** ビューアーが開いているか。 */
  branchDiffOpen: boolean;
  /** draft: 比較元ブランチ（source = 差分で「追加された側」）。まだ diff は走らない。 */
  branchDiffSource: string | null;
  /** draft: 比較先ブランチ（target = 基準側）。 */
  branchDiffTarget: string | null;
  /** 確定済みの比較指定（[比較開始]で draft からコピー）。null = まだ一度も実行していない。 */
  branchDiffApplied: BranchDiffApplied | null;
  /** draft: 3-dot（merge-base 基準、既定）か 2-dot か。次の[比較開始]で反映（自動再実行しない）。 */
  branchDiffMergeBase: boolean;
  /** 選択中のファイルパス（エディタ「選択ファイルのみ」で表示する対象）。 */
  branchDiffSelectedPath: string | null;
  /** ファイル一覧の表示モード（tree / flat）。 */
  branchDiffListMode: BranchDiffListMode;
  /** エディタ領域の表示モード（選択ファイルのみ / 一致ファイル全部）。 */
  branchDiffEditorMode: BranchDiffEditorMode;
  /** ファイル一覧の部分一致絞り込みクエリ。 */
  branchDiffFileFilter: string;
  /** ファイル一覧から除外する部分一致クエリ。 */
  branchDiffFileExclude: string;
  /** 「一致ファイル全部」差分スクロール領域の scrollTop（閉じても保持し、再オープンで復元）。 */
  branchDiffScrollTop: number;
  /** リポジトリ別に退避したブランチ差分の作業状態（非永続）。 */
  branchDiffStateByRepo: Record<string, BranchDiffRepoState>;

  setRepoPath: (path: string | null) => void;
  setRepoTransitionPath: (path: string | null) => void;
  /** タブを閉じる。閉じたのがアクティブなら repoPath を null に戻す（次に開くのは呼び出し側が決める）。 */
  removeRepoTab: (path: string) => void;
  /** タブをドラッグで並べ替える（fromIndex の要素を toIndex へ移動）。順序を永続化する。 */
  reorderRepoTabs: (fromIndex: number, toIndex: number) => void;
  /** タブを一括ソートする（パス順 / リポジトリ名順）。アクティブタブは維持し、順序を永続化する。 */
  sortRepoTabs: (mode: RepoTabSortMode) => void;
  /** 起動時復元でタブ列 + アクティブを一括設定する（永続化も行う）。 */
  restoreRepoTabs: (paths: string[], activePath: string | null) => void;

  // ── タブグループ ─────────────────────────────────────────────
  /** 新規グループを作成し、その id を返す。 */
  addTabGroup: (name: string) => string;
  renameTabGroup: (id: string, name: string) => void;
  /** 色を明示指定（undefined で自動に戻す）。 */
  setTabGroupColor: (id: string, color: string | undefined) => void;
  /** 折りたたみをトグル（永続化）。 */
  toggleTabGroupCollapsed: (id: string) => void;
  /** グループを削除（所属タブは ungrouped に戻す）。 */
  deleteTabGroup: (id: string) => void;
  /** repo タブをグループへ割当（groupId=null で外す）。 */
  assignTabToGroup: (repoPath: string, groupId: string | null) => void;
  /** 全グループの折りたたみをまとめて設定（永続化）。 */
  setAllTabGroupsCollapsed: (collapsed: boolean) => void;
  /** グループの並び順を入れ替える（永続化）。※連続ランモデルでは順序は repoTabs 由来。 */
  reorderTabGroups: (fromIndex: number, toIndex: number) => void;
  /** D&D 結果（連続ラン正規化済みの repoTabs ＋ assignments）をまとめて適用・永続化。 */
  applyTabDnd: (repoTabs: string[], assignments: Record<string, string>) => void;
  /** 「起動時に前回のタブを復元する」設定を切り替える。 */
  setRestoreTabsOnStartup: (value: boolean) => void;
  selectCommit: (commitId: string) => void;
  /** 「そこへスクロールして見せて」の信号（graphRevealTarget を設定し graphRevealNonce++）を
   * 出す。selectCommit と違い、この時点では選択（＝ diff 読み込み）は一切行わない —
   * グラフ側が対象コミットを実際に locate（必要なら page-in）してから、そのグラフ側の
   * reveal エフェクトが selectCommit を呼んで初めて選択される。まだ画面に無いコミットへ
   * ジャンプする用途（ブランチ単クリック、コミット情報パネルの「グラフで表示」等）。 */
  revealCommit: (commitId: string) => void;
  /** 先頭の WIP ノードを選択（staging モードへ）。 */
  selectWip: () => void;
  selectFile: (path: string | null, source: SelectedFileSource | null) => void;
  setDiffViewMode: (mode: DiffViewMode) => void;
  setIgnoreWhitespace: (v: boolean) => void;
  setDiffContentMode: (mode: DiffContentMode) => void;
  setDiffLanguage: (lang: string) => void;
  setCellDetailLayout: (layout: CellDetailLayout) => void;
  setCellDetailShowWhitespace: (show: boolean) => void;
  setRefFilterMode: (mode: RefFilterMode) => void;
  setCenterView: (view: CenterView) => void;
  /** 閲覧モードの ON/OFF を設定する（OFF にするとクイックオープンも閉じる）。 */
  setBrowseMode: (open: boolean) => void;
  /** 閲覧モードのビューアで開くファイル（作業ツリー相対パス）を選ぶ。 */
  selectBrowseFile: (path: string | null) => void;
  /**
   * ビューア（Monaco）にキーボードフォーカスを移すよう要求する。
   *
   * Monaco の Ctrl+F はエディタがフォーカスされていないと効かないため、
   * Ctrl+P でファイルを開いた直後などに呼ぶ。Explorer 側の選択表示は保ったまま、
   * キーボードフォーカスだけをビューアへ渡すのが狙い。
   * カウンタを増やすだけの「要求」で、実際に focus するのはビューア側。
   */
  requestViewerFocus: () => void;
  /** 閲覧履歴を戻る/進む（delta = -1 / +1）。端なら何もしない。 */
  navigateBrowseHistory: (delta: number) => void;
  /** 現在の閲覧ファイルのカーソル行を履歴に記録する（戻ってきたとき復元するため）。 */
  recordBrowseCursor: (path: string, line: number | null) => void;
  /** Explorer で今開いているファイルを可視化する（祖先を展開してスクロール）。 */
  revealBrowseFile: () => void;
  /** Explorer ツリーの除外フィルタを設定する。 */
  setBrowseExclude: (value: string) => void;
  /** Explorer ツリーの包含フィルタを設定する。 */
  setBrowseInclude: (value: string) => void;
  /** ファイル内容検索パレット（Ctrl+Shift+F）の開閉。 */
  setSearchInFilesOpen: (open: boolean) => void;
  /**
   * 検索ヒットを開く: 閲覧モードに入り、そのファイルを選び、指定行へジャンプさせ、
   * ビューアにフォーカスを移す（Ctrl+F がそのまま使えるように）。
   */
  openSearchHit: (path: string, line: number) => void;
  /** ジャンプ要求を消費済みにする（ビューアがジャンプした後に呼ぶ）。 */
  clearPendingViewerLine: () => void;
  /** Explorer フォルダの通常トグル（そのフォルダ単体の開閉。子孫へは波及しない）。 */
  toggleBrowseDir: (path: string) => void;
  /** Explorer フォルダの Alt トグル（そのフォルダ以下＝自分＋全子孫を一律に開閉）。 */
  toggleBrowseDirRecursive: (path: string) => void;
  /** Explorer 全展開。全ノードを「開き」と判定させ、描画のたびに子を遅延ロードさせる
   * （未読み込みの子孫を即座に列挙はしない）。 */
  expandAllBrowseDirs: () => void;
  /** Explorer 全折りたたみ。展開状態をすべて捨てて既定（閉じ）に戻す。 */
  collapseAllBrowseDirs: () => void;
  /** クイックオープンパレットの開閉。 */
  setQuickOpenOpen: (open: boolean) => void;
  /** 「リポジトリを開く」モーダルの開閉。 */
  setRepoOpenModalOpen: (open: boolean) => void;
  /** リポジトリタブを左右に切り替えるよう要求する（delta = -1 / +1）。 */
  requestRepoTabCycle: (delta: number) => void;
  /** 「リポジトリを開く」モーダル内のタブを切り替えるよう要求する。 */
  requestRepoOpenTabCycle: (delta: number) => void;
  setUiScale: (scale: number) => void;
  setRepoTabsPosition: (position: RepoTabsPosition) => void;
  setTerminalShell: (shell: string) => void;
  setTerminalPresentation: (presentation: TerminalPresentation) => void;
  setLargeFileSoftWarningThresholdMiB: (value: number) => void;
  setTermLevel: (level: TermLevel) => void;
  setTermCustomBase: (base: TermCustomBase) => void;
  /** id 1 件のカスタム上書きを設定する。value が空文字なら上書きを削除する。 */
  setTermCustomOverride: (id: string, value: string) => void;
  setDiffModalOpen: (open: boolean) => void;
  setGraphModalOpen: (open: boolean) => void;
  toggleGraphModalOpen: () => void;
  setStagingModalOpen: (open: boolean) => void;
  toggleStagingModalOpen: () => void;
  /** 指定パスの軽量編集モーダルを開く。 */
  openEditFile: (path: string, selection?: ISelection | null) => void;
  /** 編集モーダルを閉じる（対象パスもクリア）。 */
  closeEditFile: () => void;
  /** 指定パスのファイル履歴モーダルを開く。 */
  openFileHistory: (path: string) => void;
  /** ファイル履歴モーダルを閉じる（対象パスもクリア）。 */
  closeFileHistory: () => void;
  /** 指定ブランチのブランチ履歴モーダルを開く。 */
  openBranchHistory: (ref: string) => void;
  /** ブランチ履歴モーダルを閉じる（対象ブランチもクリア）。 */
  closeBranchHistory: () => void;
  /** 指定ブランチを source として fan-out 逆マージダイアログを開く。 */
  openFanout: (branch: string) => void;
  /** fan-out 逆マージダイアログを閉じる（source もクリア）。 */
  closeFanout: () => void;
  setLastError: (error: GitError | null) => void;
  setTerminalOpen: (open: boolean) => void;
  toggleTerminal: () => void;
  /** ブランチ切替の開始/終了を記録する。終了は余分に呼ばれても 0 未満にしない。 */
  beginBranchSwitch: () => void;
  finishBranchSwitch: () => void;
  setRepoSettingsOpen: (open: boolean) => void;

  // ── ブランチ差分ビューアー ─────────────────────────────────────
  setBranchDiffOpen: (open: boolean) => void;
  setBranchDiffSource: (source: string | null) => void;
  setBranchDiffTarget: (target: string | null) => void;
  /** draft の source/target を入れ替える（⇄ ボタン）。 */
  swapBranchDiff: () => void;
  setBranchDiffMergeBase: (mergeBase: boolean) => void;
  setBranchDiffSelectedPath: (path: string | null) => void;
  setBranchDiffListMode: (mode: BranchDiffListMode) => void;
  setBranchDiffEditorMode: (mode: BranchDiffEditorMode) => void;
  setBranchDiffFileFilter: (filter: string) => void;
  setBranchDiffFileExclude: (exclude: string) => void;
  /** 「一致ファイル全部」差分領域の scrollTop を保存する。 */
  setBranchDiffScrollTop: (top: number) => void;
  /** draft {source,target,mergeBase} を branchDiffApplied へ確定する（＝ここで初めて diff が走る）。
   * source/target 未設定または同一なら何もしない。 */
  applyBranchDiff: () => void;
  /** ビューアーを開く。opts で source/target を prefill でき、run=true なら即座に確定（比較実行）する。
   * opts 無し（ヘッダーボタン）はキャッシュ済みの直前状態をそのまま表示するだけ。 */
  openBranchDiff: (opts?: OpenBranchDiffOptions) => void;
  /** draft + 確定結果 + 選択 + 絞り込みをすべてリセット（[クリア]ボタン）。 */
  clearBranchDiff: () => void;

  // ── ブランチ一括操作サーフェス / 右クリック追加表示設定 ──────────
  /** 「ブランチ操作」サーフェス（一括操作）が開いているか。 */
  branchOpsOpen: boolean;
  openBranchOps: () => void;
  closeBranchOps: () => void;
  /** 設定: 右クリックに「指定ブランチへマージ」を追加表示するか（localStorage 永続）。 */
  branchMenuShowMergeToOne: boolean;
  /** 設定: 右クリックに「複数ブランチへマージ (fan-out)」を追加表示するか。 */
  branchMenuShowFanout: boolean;
  setBranchMenuShowMergeToOne: (value: boolean) => void;
  setBranchMenuShowFanout: (value: boolean) => void;

  // ── コンフリクト解決の Undo スタック（セッション・非永続）──────────
  /** 「戻せる操作リスト」。新しいものが末尾。git checkout -m で戻せる。 */
  conflictUndoStack: ConflictUndoEntry[];
  pushConflictResolution: (paths: string[], description: string) => void;
  /** スタック末尾を1件取り除く（Ctrl+Z で直近を戻した後など）。 */
  dropLastConflictResolution: () => void;
  /** 指定インデックスのエントリを取り除く（リストから個別に戻した後）。 */
  removeConflictResolutionAt: (index: number) => void;
  /** スタックを空にする（マージ確定/中止後など、もう戻せない時）。 */
  clearConflictUndo: () => void;
}

export const useAppStore = create<AppState>((set) => ({
  localTab: null,
  repoPath: null,
  repoTransitionPath: null,
  repoTabs: [],
  // getTabGroups() が旧データの colorIndex を採番済み。persist で移行結果を固定化する。
  tabGroups: persistTabGroups(getTabGroups()),
  // グループ定義と過去Repoの所属はユーザー設定として残し、削除済みグループへの参照だけを掃除する。
  tabGroupAssignments: (() => {
    const groups = getTabGroups();
    const knownPaths = new Set([...getSavedRepoTabs().paths, ...getRecentRepos()]);
    return persistTabGroupAssignments(
      reconcileTabGroupAssignments(
        getTabGroupAssignments(),
        knownPaths,
        new Set(groups.map((group) => group.id)),
      ),
    );
  })(),
  restoreTabsOnStartup: getRestoreTabsOnStartup(),
  graphSelection: { kind: "wip" },
  graphRevealNonce: 0,
  graphRevealTarget: null,
  selectedFilePath: null,
  selectedFileSource: null,
  diffViewMode: "inline",
  ignoreWhitespace: false,
  diffContentMode: getDiffContentMode(),
  diffLanguage: "",
  cellDetailLayout: getCellDetailLayout(),
  cellDetailShowWhitespace: getCellDetailShowWhitespace(),
  refFilterMode: "local",
  centerView: "both",
  browseMode: false,
  browseSelectedPath: null,
  viewerFocusRequest: 0,
  browseHistory: EMPTY_BROWSE_HISTORY,
  browseStateByRepo: {},
  searchInFilesOpen: false,
  repoOpenModalOpen: false,
  repoTabCycleRequest: { nonce: 0, delta: 0 },
  repoOpenTabCycleRequest: { nonce: 0, delta: 0 },
  pendingViewerLine: null,
  browseTreeSelf: new Map(),
  browseTreeCascade: new Map(),
  browseRevealRequest: 0,
  browseExclude: "",
  browseInclude: "",
  quickOpenOpen: false,
  uiScale: getUiScale(),
  repoTabsPosition: getRepoTabsPosition(),
  terminalShell: getTerminalShell(),
  terminalPresentation: getTerminalPresentation(),
  largeFileSoftWarningThresholdMiB: getLargeFileSoftWarningThresholdMiB(),
  termLevel: getTermLevel(),
  termCustomBase: getTermCustomBase(),
  termCustom: getTermCustom(),
  diffModalOpen: false,
  graphModalOpen: false,
  stagingModalOpen: false,
  editFileOpen: false,
  editFilePath: null,
  editFileSelection: null,
  fileHistoryPath: null,
  branchHistoryRef: null,
  fanoutSource: null,
  lastError: null,
  terminalOpen: false,
  branchSwitching: false,
  branchSwitchingCount: 0,
  repoSettingsOpen: false,

  cloneRunning: false,
  cloneCancelling: false,
  cloneProgress: null,
  cloneLogLines: [],
  cloneErrorMessage: null,
  cloneStartedAt: null,
  cloneDestinationPath: null,

  branchDiffOpen: false,
  branchOpsOpen: false,
  branchMenuShowMergeToOne: getBranchMenuShowMergeToOne(),
  branchMenuShowFanout: getBranchMenuShowFanout(),
  conflictUndoStack: [],
  branchDiffSource: null,
  branchDiffTarget: null,
  branchDiffApplied: null,
  branchDiffMergeBase: false,
  branchDiffSelectedPath: null,
  branchDiffListMode: "tree",
  branchDiffEditorMode: "selected",
  branchDiffFileFilter: "",
  branchDiffFileExclude: "",
  branchDiffScrollTop: 0,
  branchDiffStateByRepo: {},

  setRepoPath: (path) =>
    set((state) => {
      // 既に開いているタブと「同じ場所」なら、そのタブの表記をそのまま使い回す。
      // worktree 一覧（`/` 区切り）から開くと素の文字列比較では別物になり、同じ
      // リポジトリのタブが二重に増えていた（区切り/大小差を pathKey で吸収する）。
      const existing = path ? state.repoTabs.find((p) => samePath(p, path)) : undefined;
      const active = existing ?? path;
      // 再オープンしたRepoに所属グループが残っていれば、そのグループの隣に戻す。
      // 既存タブの選択では並びを変えない。
      const grouped = active && !existing
        ? insertRepoTabWithGroup(state.repoTabs, state.tabGroupAssignments, active, new Set(state.tabGroups.map((g) => g.id)))
        : null;
      const repoTabs = grouped?.repoTabs ?? state.repoTabs;
      // タブの開閉/切り替えのたびに永続化（次回起動で復元できるように）。
      saveRepoTabs(repoTabs, active);
      // 閲覧状態（開いているファイル / 履歴 / ツリー展開）はリポジトリ相対パスの集合なので、
      // そのまま引き継ぐと別リポジトリのパスを開いてしまう。かといって破棄すると
      // repoA ↔ repoB の往復で毎回開き直しになる。なので**リポジトリごとに退避・復帰**する。
      // 同じリポジトリへの切替（タブ再選択）では swapBrowseState が何も動かさない。
      const swap = swapBrowseState(
        state.browseStateByRepo,
        (state.localTab ?? state.repoPath),
        {
          selectedPath: state.browseSelectedPath,
          history: state.browseHistory,
          treeSelf: state.browseTreeSelf,
          treeCascade: state.browseTreeCascade,
        },
        active,
      );
      const branchDiffSwap = swapBranchDiffState(
        state.branchDiffStateByRepo,
        (state.localTab ?? state.repoPath),
        saveBranchDiffState(state),
        active,
      );
      return {
        ...tabState(active),
        ...(active && tabKind(active) !== "repo" ? { browseMode: true } : {}),
        repoTabs,
        tabGroupAssignments: grouped
          ? persistTabGroupAssignments(grouped.assignments)
          : state.tabGroupAssignments,
        ...((state.localTab ?? state.repoPath) !== active ? {
          repoSettingsOpen: false,
          diffModalOpen: false,
          graphModalOpen: false,
          stagingModalOpen: false,
          editFileOpen: false,
          editFilePath: null,
          editFileSelection: null,
          branchDiffOpen: false,
          quickOpenOpen: false,
          searchInFilesOpen: false,
          fileHistoryPath: null,
          branchHistoryRef: null,
          fanoutSource: null,
        } : {}),
        graphSelection: { kind: "wip" },
        graphRevealTarget: null,
        selectedFilePath: null,
        selectedFileSource: null,
        browseStateByRepo: swap.byRepo,
        browseSelectedPath: active && tabKind(active) === "file" ? basename(tabPath(active)) : swap.next.selectedPath,
        browseHistory: swap.next.history,
        browseTreeSelf: swap.next.treeSelf,
        browseTreeCascade: swap.next.treeCascade,
        branchDiffStateByRepo: branchDiffSwap.byRepo,
        ...restoreBranchDiffState(branchDiffSwap.next),
        // 行ジャンプ要求は一度使ったら終わりの一時的な指示なので引き継がない。
        pendingViewerLine: null,
      };
    }),

  removeRepoTab: (path) =>
    set((state) => {
      const repoTabs = state.repoTabs.filter((p) => p !== path);
      // タブを閉じた＝そのリポジトリの閲覧状態は不要。保管庫から捨てる
      // （開き直したら素の状態から始まる。閉じたのに残り続けるのは意図しない挙動）。
      const browseStateByRepo = dropBrowseState(state.browseStateByRepo, path);
      const { [path]: _removedBranchDiffState, ...branchDiffStateByRepo } = state.branchDiffStateByRepo;
      if ((state.localTab ?? state.repoPath) !== path) {
        // アクティブは変わらないのでそのまま。並びだけ永続化。
        saveRepoTabs(repoTabs, (state.localTab ?? state.repoPath));
        return { repoTabs, browseStateByRepo, branchDiffStateByRepo };
      }
      // アクティブなタブを閉じた: view をクリア（次に開くタブは呼び出し側が openRepo する）。
      saveRepoTabs(repoTabs, null);
      return {
        repoTabs,
        ...tabState(null),
        browseStateByRepo,
        branchDiffStateByRepo,
        graphSelection: { kind: "wip" },
        graphRevealTarget: null,
        selectedFilePath: null,
        selectedFileSource: null,
        // 閲覧状態もクリアする（閉じたリポジトリの内容を出したままにしない）。
        browseTreeSelf: new Map(),
        browseTreeCascade: new Map(),
        browseSelectedPath: null,
        browseHistory: EMPTY_BROWSE_HISTORY,
        branchDiffOpen: false,
        ...restoreBranchDiffState(EMPTY_BRANCH_DIFF_REPO_STATE),
        pendingViewerLine: null,
      };
    }),

  reorderRepoTabs: (fromIndex, toIndex) =>
    set((state) => {
      const n = state.repoTabs.length;
      if (
        fromIndex === toIndex ||
        fromIndex < 0 ||
        toIndex < 0 ||
        fromIndex >= n ||
        toIndex >= n
      ) {
        return {};
      }
      const repoTabs = [...state.repoTabs];
      const [moved] = repoTabs.splice(fromIndex, 1);
      repoTabs.splice(toIndex, 0, moved);
      saveRepoTabs(repoTabs, (state.localTab ?? state.repoPath));
      return { repoTabs };
    }),

  sortRepoTabs: (mode) =>
    set((state) => {
      const repoTabs = [...state.repoTabs].sort((a, b) =>
        mode === "name"
          ? basename(a).localeCompare(basename(b)) || a.localeCompare(b)
          : tabPath(a).localeCompare(tabPath(b)),
      );
      // アクティブ（repoPath）は並びが変わっても同じパスのまま維持される。
      saveRepoTabs(repoTabs, (state.localTab ?? state.repoPath));
      return { repoTabs };
    }),

  restoreRepoTabs: (paths, activePath) =>
    set((state) => {
      // ロード時の連続化マイグレーション: 復元タブ列を assignments に基づき連続ランへ並べ直す
      // （各グループが 1 つの連続ランになり、見出しが 1 回だけになる）。永続化も行う。
      const existing = new Set(state.tabGroups.map((g) => g.id));
      const knownPaths = new Set([...paths, ...getRecentRepos()]);
      const reconciled = reconcileTabGroupAssignments(
        state.tabGroupAssignments,
        knownPaths,
        existing,
      );
      const { repoTabs, assignments } = normalizeTabGroupAssignmentsForPaths(paths, reconciled, existing);
      const normalizedActivePath = activePath
        ? repoTabs.find((path) => samePath(path, activePath)) ?? null
        : null;
      saveRepoTabs(repoTabs, normalizedActivePath);
      const branchDiffSwap = swapBranchDiffState(
        state.branchDiffStateByRepo,
        (state.localTab ?? state.repoPath),
        saveBranchDiffState(state),
        normalizedActivePath,
      );
      return {
        repoTabs,
        tabGroupAssignments:
          persistTabGroupAssignments(assignments),
        ...tabState(normalizedActivePath),
        ...(normalizedActivePath && tabKind(normalizedActivePath) !== "repo" ? { browseMode: true } : {}),
        graphSelection: { kind: "wip" },
        graphRevealTarget: null,
        selectedFilePath: null,
        selectedFileSource: null,
        // 起動時復元。閲覧状態は per-repo 保管庫（起動直後は空）から取り直す。
        browseTreeSelf: new Map(),
        browseTreeCascade: new Map(),
        browseSelectedPath: normalizedActivePath && tabKind(normalizedActivePath) === "file" ? basename(tabPath(normalizedActivePath)) : null,
        browseHistory: EMPTY_BROWSE_HISTORY,
        branchDiffOpen: false,
        branchDiffStateByRepo: branchDiffSwap.byRepo,
        ...restoreBranchDiffState(branchDiffSwap.next),
        pendingViewerLine: null,
      };
    }),

  setRestoreTabsOnStartup: (value) =>
    set({ restoreTabsOnStartup: persistRestoreTabsOnStartup(value) }),

  // ── タブグループ ─────────────────────────────────────────────
  addTabGroup: (name) => {
    const id = newGroupId();
    set((state) => ({
      tabGroups: persistTabGroups([
        ...state.tabGroups,
        // 安定色キー colorIndex を採番（並べ替え/削除で他グループの色が変わらない）。
        { id, name, collapsed: false, colorIndex: nextColorIndex(state.tabGroups) },
      ]),
    }));
    return id;
  },

  renameTabGroup: (id, name) =>
    set((state) => ({
      tabGroups: persistTabGroups(state.tabGroups.map((g) => (g.id === id ? { ...g, name } : g))),
    })),

  setTabGroupColor: (id, color) =>
    set((state) => ({
      tabGroups: persistTabGroups(
        state.tabGroups.map((g) => (g.id === id ? { ...g, color: color ?? undefined } : g)),
      ),
    })),

  toggleTabGroupCollapsed: (id) =>
    set((state) => ({
      tabGroups: persistTabGroups(
        state.tabGroups.map((g) => (g.id === id ? { ...g, collapsed: !g.collapsed } : g)),
      ),
    })),

  deleteTabGroup: (id) =>
    set((state) => {
      const assignments = { ...state.tabGroupAssignments };
      for (const [path, gid] of Object.entries(assignments)) {
        if (gid === id) delete assignments[path];
      }
      return {
        tabGroups: persistTabGroups(state.tabGroups.filter((g) => g.id !== id)),
        tabGroupAssignments: persistTabGroupAssignments(assignments),
      };
    }),

  assignTabToGroup: (repoPath, groupId) =>
    set((state) => {
      const assignments = { ...state.tabGroupAssignments };
      if (groupId === null) delete assignments[repoPath];
      else assignments[repoPath] = groupId;
      return { tabGroupAssignments: persistTabGroupAssignments(assignments) };
    }),

  setAllTabGroupsCollapsed: (collapsed) =>
    set((state) => ({
      tabGroups: persistTabGroups(state.tabGroups.map((g) => ({ ...g, collapsed }))),
    })),

  reorderTabGroups: (fromIndex, toIndex) =>
    set((state) => ({
      tabGroups: persistTabGroups(moveItem(state.tabGroups, fromIndex, toIndex)),
    })),

  applyTabDnd: (repoTabs, assignments) =>
    set((state) => {
      saveRepoTabs(repoTabs, (state.localTab ?? state.repoPath));
      return { repoTabs, tabGroupAssignments: persistTabGroupAssignments(assignments) };
    }),

  selectCommit: (commitId) =>
    set({
      graphSelection: { kind: "commit", id: commitId },
      selectedFilePath: null,
      selectedFileSource: null,
    }),

  revealCommit: (commitId) =>
    set((state) => ({
      // ここでは locate 対象を示すだけで、選択（graphSelection）は一切変えない。まだ
      // グラフ上に無い/見えていないかもしれないコミットの diff をこの時点で読み込み始めると、
      // その後グラフが page-in/スクロールして辿り着いた（または失敗した）瞬間に選択が
      // 差し替わり/そのままになり、「一瞬別の diff が読み込まれてからキャンセルされる」
      // ちらつきになる。実際の選択は CommitGraphPanel の reveal エフェクトが対象を
      // 見つけた時に selectCommit を呼んで行う（見つからなければ選択は変えない）。
      graphRevealTarget: commitId,
      graphRevealNonce: state.graphRevealNonce + 1,
    })),

  selectWip: () =>
    set({ graphSelection: { kind: "wip" }, selectedFilePath: null, selectedFileSource: null }),

  selectFile: (path, source) => set({ selectedFilePath: path, selectedFileSource: source }),

  setDiffViewMode: (mode) => set({ diffViewMode: mode }),

  setIgnoreWhitespace: (v) => set({ ignoreWhitespace: v }),

  setDiffContentMode: (mode) => set({ diffContentMode: persistDiffContentMode(mode) }),
  setDiffLanguage: (lang) => set({ diffLanguage: lang }),

  setCellDetailLayout: (layout) => set({ cellDetailLayout: persistCellDetailLayout(layout) }),
  setCellDetailShowWhitespace: (show) =>
    set({ cellDetailShowWhitespace: persistCellDetailShowWhitespace(show) }),

  setRefFilterMode: (mode) => set({ refFilterMode: mode }),

  // コミット表示に切り替えても graphSelection は変えない（履歴に戻った時に選択を
  // 保持するため）。コミット表示中に staging を出すのは detail 側で
  // centerView==="commit" を見て判定する（belt-and-suspenders の (b)）。
  setCenterView: (view) => set({ centerView: view }),

  // 閲覧モードを閉じるときはクイックオープンも一緒に閉じる（開きっぱなしを防ぐ）。
  setBrowseMode: (open) => set((state) => ({
    browseMode: open,
    ...(open ? {} : { quickOpenOpen: false }),
    ...(state.terminalPresentation === "page" ? { terminalOpen: false } : {}),
  })),
  selectBrowseFile: (path) =>
    set((s) => ({
      browseSelectedPath: path,
      // 開いたファイルを履歴に積む（同じファイルの連続選択は積まれない）。
      browseHistory: path ? pushHistory(s.browseHistory, path) : s.browseHistory,
    })),

  navigateBrowseHistory: (delta) =>
    set((s) => {
      const next = navigateHistory(s.browseHistory, delta);
      // 端に着いていたら state ごと同一なので何もしない。
      if (next === s.browseHistory) return {};
      const entry = currentEntry(next);
      if (!entry) return {};
      return {
        browseHistory: next,
        browseSelectedPath: entry.path,
        // 離れたときのカーソル行へ戻す（未記録なら先頭のまま）。
        pendingViewerLine: entry.line,
        // 履歴移動でもビューアで操作を続けたいのでフォーカスを渡す。
        viewerFocusRequest: s.viewerFocusRequest + 1,
      };
    }),

  recordBrowseCursor: (path, line) =>
    set((s) => {
      const next = recordCursor(s.browseHistory, path, line);
      return next === s.browseHistory ? {} : { browseHistory: next };
    }),

  requestViewerFocus: () => set((s) => ({ viewerFocusRequest: s.viewerFocusRequest + 1 })),

  // クイックオープンと排他（setQuickOpenOpen 側と対称）。
  setRepoOpenModalOpen: (open) => set({ repoOpenModalOpen: open }),

  requestRepoTabCycle: (delta) =>
    set((s) => ({ repoTabCycleRequest: { nonce: s.repoTabCycleRequest.nonce + 1, delta } })),

  requestRepoOpenTabCycle: (delta) =>
    set((s) => ({
      repoOpenTabCycleRequest: { nonce: s.repoOpenTabCycleRequest.nonce + 1, delta },
    })),

  revealBrowseFile: () =>
    set((s) => {
      const path = s.browseSelectedPath;
      if (!path) return {};
      // 祖先ディレクトリを順に「開き」にする（ツリーは遅延ロードなので、開き扱いに
      // すれば描画時にその階層が読み込まれる）。
      const self = new Map(s.browseTreeSelf);
      const parts = path.split("/").filter(Boolean);
      let acc = "";
      for (let i = 0; i < parts.length - 1; i++) {
        acc = acc === "" ? parts[i] : `${acc}/${parts[i]}`;
        self.set(acc, true);
      }
      return { browseTreeSelf: self, browseRevealRequest: s.browseRevealRequest + 1 };
    }),

  setBrowseExclude: (value) => set({ browseExclude: value }),
  setBrowseInclude: (value) => set({ browseInclude: value }),

  setSearchInFilesOpen: (open) =>
    set(open ? { searchInFilesOpen: true, quickOpenOpen: false } : { searchInFilesOpen: false }),

  openSearchHit: (path, line) =>
    set((s) => ({
      // 検索は履歴/変更ビューからも開けるので、閲覧モードに入れてビューアを出す。
      browseMode: true,
      ...(s.terminalPresentation === "page" ? { terminalOpen: false } : {}),
      browseSelectedPath: path,
      pendingViewerLine: line,
      searchInFilesOpen: false,
      // Explorer の選択表示は残したまま、キーボードフォーカスはビューアへ。
      viewerFocusRequest: s.viewerFocusRequest + 1,
    })),

  clearPendingViewerLine: () => set({ pendingViewerLine: null }),

  // Explorer ツリーの展開状態は browseTree.ts の純関数で遷移させ、結果の 2 マップを差し替える。
  toggleBrowseDir: (path) =>
    set((state) => {
      const next = toggleBrowseTreeDir(
        { self: state.browseTreeSelf, cascade: state.browseTreeCascade },
        path,
      );
      return { browseTreeSelf: next.self, browseTreeCascade: next.cascade };
    }),
  toggleBrowseDirRecursive: (path) =>
    set((state) => {
      const next = toggleBrowseTreeDirRecursive(
        { self: state.browseTreeSelf, cascade: state.browseTreeCascade },
        path,
      );
      return { browseTreeSelf: next.self, browseTreeCascade: next.cascade };
    }),
  expandAllBrowseDirs: () => {
    const next = expandAllBrowseTree();
    set({ browseTreeSelf: next.self, browseTreeCascade: next.cascade });
  },
  collapseAllBrowseDirs: () => {
    const next = collapseAllBrowseTree();
    set({ browseTreeSelf: next.self, browseTreeCascade: next.cascade });
  },

  // Ctrl+P と Ctrl+Shift+F はどちらも検索パレットで、同時に開いても意味が無い
  // （後から開いた方が前面に出ず「裏に表示される」ように見えていた）。排他にする。
  setQuickOpenOpen: (open) =>
    set(open ? { quickOpenOpen: true, searchInFilesOpen: false } : { quickOpenOpen: false }),

  setUiScale: (scale) => set({ uiScale: persistUiScale(scale) }),

  setRepoTabsPosition: (position) =>
    set({ repoTabsPosition: persistRepoTabsPosition(position) }),

  setTerminalShell: (shell) => set({ terminalShell: persistTerminalShell(shell) }),
  setTerminalPresentation: (presentation) => set({ terminalPresentation: persistTerminalPresentation(presentation) }),
  setLargeFileSoftWarningThresholdMiB: (value) =>
    set({
      largeFileSoftWarningThresholdMiB: persistLargeFileSoftWarningThresholdMiB(value),
    }),

  setRepoTransitionPath: (path) => set({ repoTransitionPath: path }),

  setTermLevel: (level) => set({ termLevel: persistTermLevel(level) }),
  setTermCustomBase: (base) => set({ termCustomBase: persistTermCustomBase(base) }),
  setTermCustomOverride: (id, value) =>
    set((state) => {
      const next = { ...state.termCustom };
      if (value === "") delete next[id];
      else next[id] = value;
      return { termCustom: persistTermCustom(next) };
    }),

  setDiffModalOpen: (open) => set({ diffModalOpen: open }),

  setGraphModalOpen: (open) => set({ graphModalOpen: open }),
  toggleGraphModalOpen: () => set((state) => ({ graphModalOpen: !state.graphModalOpen })),

  setStagingModalOpen: (open) => set({ stagingModalOpen: open }),
  toggleStagingModalOpen: () => set((state) => ({ stagingModalOpen: !state.stagingModalOpen })),

  openEditFile: (path, selection = null) => set({ editFileOpen: true, editFilePath: path, editFileSelection: selection }),
  closeEditFile: () => set({ editFileOpen: false, editFilePath: null, editFileSelection: null }),

  openFileHistory: (path) => set({ fileHistoryPath: path }),
  closeFileHistory: () => set({ fileHistoryPath: null }),

  openBranchHistory: (ref) => set({ branchHistoryRef: ref }),
  closeBranchHistory: () => set({ branchHistoryRef: null }),

  openFanout: (branch) => set({ fanoutSource: branch }),
  closeFanout: () => set({ fanoutSource: null }),

  openBranchOps: () => set({ branchOpsOpen: true }),
  closeBranchOps: () => set({ branchOpsOpen: false }),
  setBranchMenuShowMergeToOne: (value) =>
    set({ branchMenuShowMergeToOne: persistShowMergeToOne(value) }),
  setBranchMenuShowFanout: (value) => set({ branchMenuShowFanout: persistShowFanout(value) }),

  pushConflictResolution: (paths, description) =>
    set((state) => ({ conflictUndoStack: [...state.conflictUndoStack, { paths, description }] })),
  dropLastConflictResolution: () =>
    set((state) => ({ conflictUndoStack: state.conflictUndoStack.slice(0, -1) })),
  removeConflictResolutionAt: (index) =>
    set((state) => ({ conflictUndoStack: state.conflictUndoStack.filter((_, i) => i !== index) })),
  clearConflictUndo: () => set({ conflictUndoStack: [] }),

  setLastError: (error) => set({ lastError: error }),

  setTerminalOpen: (open) => set({ terminalOpen: open }),
  toggleTerminal: () => set((state) => ({ terminalOpen: !state.terminalOpen })),
  beginBranchSwitch: () =>
    set((state) => {
      const branchSwitchingCount = state.branchSwitchingCount + 1;
      return { branchSwitching: true, branchSwitchingCount };
    }),
  finishBranchSwitch: () =>
    set((state) => {
      const branchSwitchingCount = Math.max(0, state.branchSwitchingCount - 1);
      return { branchSwitching: branchSwitchingCount > 0, branchSwitchingCount };
    }),

  setRepoSettingsOpen: (open) => set({ repoSettingsOpen: open }),

  // ── クローン進捗セッション ────────────────────────────────────
  startCloneSession: (destinationPath) =>
    set({
      cloneRunning: true,
      cloneCancelling: false,
      cloneProgress: null,
      cloneLogLines: [],
      cloneErrorMessage: null,
      cloneStartedAt: Date.now(),
      cloneDestinationPath: destinationPath,
    }),

  setCloneProgress: (progress) =>
    set((state) => ({
      cloneProgress: progress,
      // raw は describeCloneEvent({type:"progress",...progress}) と同じ値（生テキストそのまま）。
      cloneLogLines: [...state.cloneLogLines, progress.raw],
    })),

  appendCloneLog: (line) =>
    set((state) => ({ cloneLogLines: [...state.cloneLogLines, line] })),

  setCloneCancelling: (value) => set({ cloneCancelling: value }),

  setCloneErrorMessage: (message) => set({ cloneErrorMessage: message }),

  finishCloneSession: ({ success, message }) =>
    set({
      cloneRunning: false,
      cloneCancelling: false,
      cloneErrorMessage: success ? null : (message ?? null),
    }),

  // ── ブランチ差分ビューアー ─────────────────────────────────────
  setBranchDiffOpen: (open) => set({ branchDiffOpen: open }),
  setBranchDiffSource: (source) => set({ branchDiffSource: source }),
  setBranchDiffTarget: (target) => set({ branchDiffTarget: target }),
  swapBranchDiff: () =>
    set((state) => ({
      branchDiffSource: state.branchDiffTarget,
      branchDiffTarget: state.branchDiffSource,
    })),
  setBranchDiffMergeBase: (mergeBase) => set({ branchDiffMergeBase: mergeBase }),
  setBranchDiffSelectedPath: (path) => set({ branchDiffSelectedPath: path }),
  setBranchDiffListMode: (mode) => set({ branchDiffListMode: mode }),
  setBranchDiffEditorMode: (mode) => set({ branchDiffEditorMode: mode }),
  setBranchDiffFileFilter: (filter) => set({ branchDiffFileFilter: filter }),
  setBranchDiffFileExclude: (exclude) => set({ branchDiffFileExclude: exclude }),
  setBranchDiffScrollTop: (top) => set({ branchDiffScrollTop: top }),

  applyBranchDiff: () =>
    set((state) => {
      const source = state.branchDiffSource;
      const target = state.branchDiffTarget;
      // source/target が未設定または同一なら比較対象にならないので何もしない。
      if (!source || !target || source === target) return {};
      return {
        branchDiffApplied: { source, target, mergeBase: state.branchDiffMergeBase },
      };
    }),

  openBranchDiff: (opts) =>
    set((state) => {
      const source = opts?.source ?? state.branchDiffSource;
      const target = opts?.target ?? state.branchDiffTarget;
      const next: Partial<AppState> = {
        branchDiffOpen: true,
        branchDiffSource: source,
        branchDiffTarget: target,
      };
      // run=true（ブランチ右クリック等の 1 アクション起動）なら即座に確定して比較を走らせる。
      // 単なるヘッダーボタン（opts 無し）はキャッシュ済みの直前状態を表示するだけで再実行しない。
      if (opts?.run && source && target && source !== target) {
        next.branchDiffApplied = {
          source,
          target,
          mergeBase: state.branchDiffMergeBase,
          remergeCommit: opts.remergeCommit,
        };
        // 新しい比較を確定したときは、前回の（別ブランチの）選択ファイルを持ち越さない。
        next.branchDiffSelectedPath = null;
      }
      return next;
    }),

  clearBranchDiff: () =>
    set({
      branchDiffSource: null,
      branchDiffTarget: null,
      branchDiffApplied: null,
      branchDiffSelectedPath: null,
      branchDiffFileFilter: "",
      branchDiffFileExclude: "",
      branchDiffMergeBase: false,
      branchDiffScrollTop: 0,
    }),
}));

/** RefFilterMode → workspace.log の refs 引数。backend が refs を positional revision 引数として
 * そのまま渡すため、`--branches` / `--all` を literal に渡す（ARCHITECTURE.md の MVP 指示通り）。
 * スコープが小さい順:
 *   head  … 現在のブランチ (HEAD) の履歴のみ。refs: [] を渡す。
 *   local … ローカルブランチ全部。refs: ["--branches"]。
 *   all   … 全 ref。refs: ["--all"]。
 */
export function refsForFilterMode(mode: RefFilterMode): string[] {
  switch (mode) {
    case "head":
      return [];
    case "local":
      return ["--branches"];
    case "all":
      return ["--all"];
  }
}
