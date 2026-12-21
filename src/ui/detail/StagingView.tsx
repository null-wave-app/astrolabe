import { tr } from "../../lib/i18n";
import { isValidElement, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Group, Panel, Separator, useDefaultLayout } from "react-resizable-panels";
import { revealItemInDir } from "@tauri-apps/plugin-opener";

import { workspace } from "../../services";
import type { FileChange } from "../../domain/types";
import { joinPath, samePath } from "../../lib/path";
import { registerOpenWithApp } from "../common/openWithActions";
import { copyText } from "../../lib/clipboard";
import { buildPathTree, collectDirPaths, type TreeNode } from "../diff/branchDiffTree";
import { TreeExpandButtons } from "../common/TreeExpandButtons";
import { treeArrowAction } from "../common/treeArrowAction";
import { useAppStore, type ConflictUndoEntry } from "../../store/app";
import { useGitErrorHandler } from "../hooks/useGitError";
import { invalidateRepoQueries, useStatusQuery } from "../hooks/queries";
import { LAYOUT_ID_STAGING } from "../common/layout";
import { useStagingOrder } from "../../lib/stagingOrder";
import { resolveConflicts } from "../../lib/conflictMarkers";
import { conflictResolutionDescription } from "../../lib/conflictUndo";
import { getCommitDraft, setCommitDraft } from "../../lib/commitDraft";
import { ConfirmDialog } from "../common/ConfirmDialog";
import { GitOpsToolbar } from "../common/GitOpsToolbar";
import { SearchWithExclude } from "../common/SearchWithExclude";
import { useContextMenu, type ContextMenuItem } from "../common/ContextMenu";
import { FileRow } from "./FileRow";
import { ConflictRow } from "./ConflictRow";

/** ボタン/確認文言に使う「どの側で解決するか」。 */
type ConflictChoice = "ours" | "theirs" | "both" | "recreate";

/** 長いブランチ名はボタンで潰れるので短縮（title には実名を出す）。 */
function truncateName(name: string, max = 14): string {
  return name.length > max ? `${name.slice(0, max - 1)}…` : name;
}

function formatByteSize(bytes: number): string {
  if (bytes < 1_000) return `${bytes} B`;
  if (bytes < 1_000_000) return `${(bytes / 1_000).toFixed(1)} kB`;
  if (bytes < 1_000_000_000) return `${(bytes / 1_000_000).toFixed(1)} MB`;
  return `${(bytes / 1_000_000_000).toFixed(2)} GB`;
}

/** 選択に含まれる各パスの competing side を「両方」で畳んで stage する。 */
async function resolveBothForPaths(paths: string[]): Promise<void> {
  for (const p of paths) {
    const { text } = await workspace.fileContent(p, { kind: "workdir" });
    await workspace.writeFile(p, resolveConflicts(text, "both"));
    await workspace.stage([p]);
  }
}

// パネルサイズを localStorage に永続化するためのストレージ（App.tsx と同じパターン）。
const layoutStorage = typeof localStorage !== "undefined" ? localStorage : undefined;

type ListKind = "staged" | "unstaged" | "conflicted";

/** Unstaged の破壊的操作。破棄は tracked、削除は untracked のみを対象にする。 */
export type DestructiveAction = "discard" | "delete";

export interface PendingDestructiveAction {
  action: DestructiveAction;
  /** 確認ダイアログを開いた時点のリポジトリ。確認対象を別 repo に持ち越さない。 */
  repoPath: string;
  /** 確認ダイアログを開いた時点で固定した repo 相対パス。 */
  paths: string[];
}

/**
 * 選択された unstaged パスから、実行する破壊操作に適合するものだけを返す。
 * tracked/untracked が混在した選択で tracked 行から「破棄」を選んでも untracked
 * を delete 側へ誤って渡さず、逆方向も同様に防ぐ。status に存在しない stale な
 * パスと埋め込みリポジトリも安全のため除外する。
 */
export function destructivePaths(
  action: DestructiveAction,
  clickedPath: string,
  selectedPaths: readonly string[],
  unstaged: readonly FileChange[],
): string[] {
  const requested = selectedPaths.length > 0 && selectedPaths.includes(clickedPath)
    ? selectedPaths
    : [clickedPath];
  const byPath = new Map(unstaged.map((file) => [file.path, file]));
  return requested.filter((path) => {
    const file = byPath.get(path);
    if (!file || file.embeddedRepository) return false;
    const untracked = file.unstaged === "untracked";
    return action === "delete" ? untracked : !untracked;
  });
}

/** 確認ダイアログの repo スナップショットがまだアクティブかを判定する。 */
export function isDestructiveRepoCurrent(snapshot: string | null, current: string | null): boolean {
  return snapshot !== null && current !== null && samePath(snapshot, current);
}

interface Selection {
  /** 選択が属するリスト（1 つのリストの中でのみ複数選択できる）。 */
  kind: ListKind | null;
  paths: Set<string>;
  /** shift 範囲選択の起点。 */
  anchor: string | null;
}

const EMPTY_SELECTION: Selection = { kind: null, paths: new Set(), anchor: null };

/** Tree / 一覧 の表示モード。既定は既存ユーザーを驚かせない「一覧」（フラット）。 */
type StagingListMode = "flat" | "tree";
/** Tree モードのみを持つセクション（Conflicted は特殊 UI なので対象外）。 */
type TreeKind = "staged" | "unstaged";

const COLLAPSED_KEY = "gitgui.staging.collapsedDirs";

function listModeKey(kind: TreeKind): string {
  return `gitgui.staging.${kind}ListMode`;
}

function readListMode(kind: TreeKind): StagingListMode {
  if (typeof localStorage !== "undefined") {
    const v = localStorage.getItem(listModeKey(kind));
    if (v === "tree" || v === "flat") return v;
  }
  return "flat";
}

function writeListMode(kind: TreeKind, mode: StagingListMode): void {
  if (typeof localStorage !== "undefined") localStorage.setItem(listModeKey(kind), mode);
}

type CollapsedState = { unstaged: Set<string>; staged: Set<string> };

/** 折りたたみ中ディレクトリの集合（既定＝全展開なので「畳んだものだけ」を保存する）。 */
function readCollapsed(): CollapsedState {
  const empty: CollapsedState = { unstaged: new Set(), staged: new Set() };
  if (typeof localStorage === "undefined") return empty;
  try {
    const raw = localStorage.getItem(COLLAPSED_KEY);
    if (!raw) return empty;
    const parsed = JSON.parse(raw) as { unstaged?: string[]; staged?: string[] };
    return {
      unstaged: new Set(parsed.unstaged ?? []),
      staged: new Set(parsed.staged ?? []),
    };
  } catch {
    return empty;
  }
}

function writeCollapsed(c: CollapsedState): void {
  if (typeof localStorage === "undefined") return;
  localStorage.setItem(
    COLLAPSED_KEY,
    JSON.stringify({ unstaged: [...c.unstaged], staged: [...c.staged] }),
  );
}

/** ツリーノード配下の全ファイル（葉）のパスを集める（フォルダ一括 stage/unstage 用）。 */
function collectLeafPaths(node: TreeNode): string[] {
  if (node.kind === "file") return [node.path];
  return node.children.flatMap(collectLeafPaths);
}

/**
 * Alt(Option)+click 用: クリックしたフォルダ node 自身とその配下の全フォルダを
 * まとめて畳む/展開する（collapse-all / expand-all within that subtree）。
 * 方向はクリックしたフォルダ自身の「現在の状態」で決める:
 *   - 現在畳まれている（collapsedSet に node.path がある）→ 自身+子孫を全部展開（削除）
 *   - 現在展開されている → 自身+子孫を全部畳む（追加）
 * 通常クリック（toggleDir）は node.path 単体だけをトグルするのに対し、こちらは
 * node.path を根とする部分木の全ディレクトリ（collectDirPaths([node]) が返す
 * node 自身 + 子孫ディレクトリ）を一括で同じ方向に揃える。
 * 依存ゼロの純関数（StagingView.test.ts でテスト）。
 */
export function applyAltFolderToggle(collapsedSet: Set<string>, node: TreeNode): Set<string> {
  const dirPaths = collectDirPaths([node]);
  const next = new Set(collapsedSet);
  const collapsing = !collapsedSet.has(node.path);
  for (const p of dirPaths) {
    if (collapsing) next.add(p);
    else next.delete(p);
  }
  return next;
}

/**
 * キーボードで選択を動かした結果を求める（純関数）。
 *
 * `paths` は「今表示されている順」のパス列。`current` は今の基準位置（無ければ端から）。
 * - `extend=false`: 1 件だけ選び直す（フォーカス移動）。
 * - `extend=true`: `anchor` からの範囲選択に広げる（Shift+↑↓）。anchor が無ければ current を起点にする。
 *
 * 端で止まる（循環しない）。Explorer 等と挙動を揃え、行き過ぎて反対側へ飛ぶ事故を防ぐ。
 * 依存ゼロなので StagingView.test.ts でテストできる。
 */
export function moveSelectionPaths(
  paths: readonly string[],
  current: string | null,
  anchor: string | null,
  delta: number,
  extend: boolean,
): { paths: Set<string>; anchor: string; focus: string } | null {
  if (paths.length === 0) return null;
  const curIdx = current ? paths.indexOf(current) : -1;
  // 未選択からの ↓ は先頭、↑ は末尾から入る。
  const from = curIdx >= 0 ? curIdx : delta > 0 ? -1 : paths.length;
  const next = Math.min(paths.length - 1, Math.max(0, from + delta));
  const focus = paths[next];

  if (!extend) return { paths: new Set([focus]), anchor: focus, focus };

  const anchorIdx = anchor ? paths.indexOf(anchor) : -1;
  const base = anchorIdx >= 0 ? anchorIdx : Math.max(0, from);
  const [lo, hi] = base < next ? [base, next] : [next, base];
  return {
    paths: new Set(paths.slice(lo, hi + 1)),
    anchor: paths[base],
    focus,
  };
}

/**
 * セクション（Unstaged / Staged）の「すべて折りたたむ」。そのツリーに含まれる
 * 全フォルダを畳んだ状態の集合を返す。
 *
 * Staging の展開状態は「畳まれているフォルダの集合」で持つ（既定＝展開）ため、
 * 全折りたたみは全フォルダパスを詰める操作になる。閲覧モード側（browseTree）とは
 * 逆向きのモデルなので、共通化せず各々の意味で実装する。
 * 依存ゼロの純関数（StagingView.test.ts でテスト）。
 */
export function collapseAllDirs(nodes: TreeNode[]): Set<string> {
  return new Set(collectDirPaths(nodes));
}

/** セクションの「すべて展開」。畳み状態を捨てて既定（全展開）に戻す。 */
export function expandAllDirs(): Set<string> {
  return new Set();
}

/**
 * パス部分一致（大文字小文字無視）で絞り込む。空クエリは全件。rename の元パスも対象。
 * exclude は空白/カンマ区切りの部分文字列リスト（case-insensitive）。いずれかを含むパスは
 * （query にマッチしていても）落とす。exclude が空なら除外なし。純関数（テスト対象）。
 */
export function filterFiles(list: FileChange[], query: string, exclude = ""): FileChange[] {
  const q = query.trim().toLowerCase();
  const terms = exclude
    .split(/[\s,]+/)
    .map((t) => t.trim().toLowerCase())
    .filter((t) => t.length > 0);

  const matchesQuery = (f: FileChange): boolean => {
    if (!q) return true;
    return (
      f.path.toLowerCase().includes(q) ||
      (f.origPath?.toLowerCase().includes(q) ?? false)
    );
  };
  const isExcluded = (f: FileChange): boolean => {
    if (terms.length === 0) return false;
    const p = f.path.toLowerCase();
    const orig = f.origPath?.toLowerCase() ?? "";
    return terms.some((t) => p.includes(t) || (orig !== "" && orig.includes(t)));
  };

  if (!q && terms.length === 0) return list;
  return list.filter((f) => matchesQuery(f) && !isExcluded(f));
}

interface VisibleStagingEntry {
  key: string;
  path: string;
  kind: "dir" | "file";
}

/** Render order used by both the virtualized rows and arrow-key navigation. */
function visibleStagingEntries(
  list: FileChange[],
  mode: StagingListMode,
  collapsed: ReadonlySet<string>,
): VisibleStagingEntry[] {
  if (mode === "flat") return list.map((file) => ({ key: file.path, path: file.path, kind: "file" }));
  const tree = buildPathTree(list.map((file) => file.path));
  const entries: VisibleStagingEntry[] = [];
  const walk = (nodes: TreeNode[]) => {
    for (const node of nodes) {
      if (node.kind === "dir") {
        entries.push({ key: `dir:${node.path}`, path: node.path, kind: "dir" });
        if (!collapsed.has(node.path)) walk(node.children);
      } else {
        entries.push({ key: node.path, path: node.path, kind: "file" });
      }
    }
  };
  walk(tree);
  return entries;
}

/**
 * Tree 表示のフォルダ 1 行。クリックで展開/畳み、Alt+click で配下フォルダを一括で
 * 展開/畳み、hover で一括 stage/unstage ボタンを出す（従来通り）。それに加えて
 * 右クリックメニュー（パスをコピー / フルパスをコピー / エクスプローラーで表示、
 * および一括 stage/unstage）を持つ。walk() のループ内では hooks を呼べない
 * （行数が可変＝呼び出し回数が render ごとに変わり Rules of Hooks に反する）ため、
 * 独立コンポーネントに切り出して各行が自分の useContextMenu() を 1 つずつ持つ形にする
 * （FileRow / ConflictRow と同じ形）。メニューが開いている間は row-context-target で
 * ハイライトし、閉じると自動的に消える。
 */
function FolderRow({
  node,
  depth,
  kind,
  isCollapsed,
  leafPaths,
  busy,
  repoPath,
  onToggle,
  onBulk,
  workspaceSelected,
  onWorkspaceFocus,
}: {
  node: TreeNode;
  depth: number;
  kind: TreeKind;
  isCollapsed: boolean;
  leafPaths: string[];
  busy: boolean;
  repoPath: string | null;
  onToggle: (e: React.MouseEvent) => void;
  onBulk: () => void;
  workspaceSelected?: boolean;
  onWorkspaceFocus?: () => void;
}) {
  const menu = useContextMenu();

  const bulkLabel =
    kind === "unstaged"
      ? tr("stagingView.stageThisFolderFiles", leafPaths.length)
      : tr("stagingView.unstageThisFolderItems", leafPaths.length);

  // トップレベルの revealFile（ファイル用）と同じガード: repoPath が無ければ何もしない
  // （StagingView 側は untracked 削除直後など repoPath が一瞬 null になり得る状態を
  // 想定して、常に握り潰す作りになっている）。
  const revealFolder = () => {
    if (!repoPath) return;
    void revealItemInDir(joinPath(repoPath, node.path)).catch(() => {});
  };

  // FileRow と同じグルーピング: 上＝ git 操作（一括 stage/unstage）、下＝その他
  // （エクスプローラー表示 / パスのコピー）。両方に項目があれば区切り線を挟む。
  const gitItems: ContextMenuItem[] =
    leafPaths.length > 0 ? [{ label: bulkLabel, onClick: onBulk }] : [];
  const otherItems: ContextMenuItem[] = [
    { label: tr("browseExplorer.showInFileExplorer"), onClick: revealFolder },
    { label: tr("browseExplorer.copyPath"), onClick: () => void copyText(node.path) },
    ...(repoPath
      ? [{ label: tr("browseExplorer.copyFullPath"), onClick: () => void copyText(joinPath(repoPath, node.path)) }]
      : []),
  ];
  const menuItems: ContextMenuItem[] = [
    ...gitItems,
    ...(gitItems.length > 0 ? [{ label: "", separator: true }] : []),
    ...otherItems,
  ];

  const bulkClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    onBulk();
  };

  return (
    <div
      key={`dir:${node.path}`}
      data-workspace-entry={`dir:${node.path}`}
      className={`group flex items-center gap-1 py-px pr-2 text-xs leading-5 hover:bg-base-content/10 ${
        menu.isOpen ? "row-context-target" : ""
      } ${workspaceSelected ? "bg-primary/10 ring-1 ring-primary/60" : ""}`}
      style={{ paddingLeft: `${depth * 0.75 + 0.375}rem` }}
      role="button"
      tabIndex={0}
      title={tr("stagingView.altClickToCollapseOrExpand", node.path)}
      data-workspace-selected={workspaceSelected ? "" : undefined}
      onFocus={onWorkspaceFocus}
      onClick={onToggle}
      onContextMenu={(e) => menu.open(e, menuItems)}
    >
      {menu.element}
      <span className="w-3 shrink-0 text-center font-mono opacity-60">
        {isCollapsed ? "▸" : "▾"}
      </span>
      <span className="flex-1 truncate opacity-80">{node.name}/</span>
      {/* フォルダ一括操作: unstaged=＋(このフォルダをまとめてステージ) / staged=−(まとめてアンステージ)。 */}
      <span className="flex shrink-0 items-center opacity-0 group-hover:opacity-100">
        <button
          type="button"
          className="btn btn-xs btn-ghost px-1"
          disabled={busy || leafPaths.length === 0}
          onClick={bulkClick}
          title={
            kind === "unstaged"
              ? tr("stagingView.stageAllFilesInThisFolder", leafPaths.length)
              : tr("stagingView.unstageAllFilesInThisFolder", leafPaths.length)
          }
        >
          {kind === "unstaged" ? "+" : "−"}
        </button>
      </span>
    </div>
  );
}

/**
 * Staging のファイル行を仮想化するスクロールコンテナ。
 *
 * status が数万件あるリポジトリでツリーを全展開すると、従来は全 FileRow / FolderRow
 * を一度に DOM へ入れていた。行は常に一行表示なので固定高さで十分に見積もれ、画面近傍
 * の行だけを mount することで、展開直後の React/ブラウザ負荷を件数に比例させない。
 * rows 自体の flatten は選択範囲・一括操作の順序を保つため親で行うが、重い行コンポーネント
 * と各行の context-menu hook は可視範囲に限定される。
 */
function VirtualizedStagingRows({
  rows,
  empty,
  focusKey,
}: {
  rows: ReactNode[];
  empty?: ReactNode;
  focusKey?: string | null;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const rowVirtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 22,
    overscan: 16,
    // FileRow / FolderRow の key を再利用し、折りたたみ・絞り込み後も同じ行の
    // 測定値を引き継ぐ。ReactNode でない空行だけ index にフォールバックする。
    getItemKey: (index) => {
      const row = rows[index];
      return isValidElement(row) && row.key != null ? row.key : index;
    },
  });
  const rowVirtualizerRef = useRef(rowVirtualizer);
  rowVirtualizerRef.current = rowVirtualizer;
  useEffect(() => {
    if (!focusKey) return;
    const index = rows.findIndex((row) => isValidElement(row) && String(row.key) === focusKey);
    if (index >= 0) rowVirtualizerRef.current.scrollToIndex(index, { align: "auto" });
  }, [focusKey, rows]);
  const virtualRows = rowVirtualizer.getVirtualItems();

  return (
    <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto">
      <div
        className="relative w-full"
        style={{ height: `${rowVirtualizer.getTotalSize()}px` }}
      >
        {virtualRows.map((virtualRow) => (
          <div
            key={virtualRow.key}
            data-index={virtualRow.index}
            ref={rowVirtualizer.measureElement}
            className="absolute left-0 top-0 w-full"
            // transform は fixed の ContextMenu をこの行ラッパー基準にしてしまう。
            // top なら fixed menu は従来どおり viewport 基準のままになる。
            style={{ top: `${virtualRow.start}px` }}
          >
            {rows[virtualRow.index]}
          </div>
        ))}
      </div>
      {empty}
    </div>
  );
}

/**
 * WIP 選択時の detail 左カラム。Unstaged / Staged / コミットメッセージは縦方向に
 * ドラッグでリサイズ可能な 3 パネル（高さは localStorage に永続化）、conflicted が
 * あれば全パネルの上に固定表示。コミットメッセージ欄は Separator ドラッグで伸縮する
 * 専用パネルに収め、textarea 自体の native resize（下端ハンドル）は使わない。
 * ファイル行は複数選択対応（plain=単一 / shift=範囲 / ctrl|cmd=トグル）で、
 * stage/unstage/discard/delete は選択全体にバッチ適用する。
 */
export function StagingView() {
  const stagingRootRef = useRef<HTMLDivElement>(null);
  const repoPath = useAppStore((s) => s.repoPath);
  const centerView = useAppStore((s) => s.centerView);
  const selectFile = useAppStore((s) => s.selectFile);
  const setStagingModalOpen = useAppStore((s) => s.setStagingModalOpen);
  const openEditFile = useAppStore((s) => s.openEditFile);
  const openFileHistory = useAppStore((s) => s.openFileHistory);
  // コンフリクト解決の Undo スタック（グローバル・セッション）。ファイルがリストから
  // 消えても直前の解決を戻せるよう、per-file ボタンではなくここで一元管理する。
  const conflictUndoStack = useAppStore((s) => s.conflictUndoStack);
  const pushConflictResolution = useAppStore((s) => s.pushConflictResolution);
  const removeConflictResolutionAt = useAppStore((s) => s.removeConflictResolutionAt);
  const clearConflictUndo = useAppStore((s) => s.clearConflictUndo);

  const [message, setMessage] = useState(() => getCommitDraft(repoPath));
  const [amend, setAmend] = useState(false);
  const [sizeRankingOpen, setSizeRankingOpen] = useState(false);
  const [sizeRankingFilter, setSizeRankingFilter] = useState("");
  const [sel, setSel] = useState<Selection>(EMPTY_SELECTION);
  const [focusedEntry, setFocusedEntry] = useState<{ kind: ListKind; key: string } | null>(null);
  // Conflicted の複数選択（FileRow の diff プレビュー選択とは独立のチェックボックス）。
  const [checkedConflicts, setCheckedConflicts] = useState<Set<string>>(new Set());
  // 「戻せる操作」ポップオーバーの開閉。Ctrl+Z でも開く（§3）。
  const [undoMenuOpen, setUndoMenuOpen] = useState(false);
  // バルク解決の確認ダイアログ対象。paths を確定させてから確認する。
  const [pendingResolve, setPendingResolve] = useState<
    { choice: ConflictChoice; paths: string[]; scope: "all" | "selected" } | null
  >(null);
  // 破棄/削除の確認対象。repo と paths はダイアログを開いた時点で凍結する。
  const [pendingDestructive, setPendingDestructive] = useState<PendingDestructiveAction | null>(null);
  const stagingOrder = useStagingOrder();

  // 各リストのパス絞り込み（§1）。セクションごとにローカル。空＝全件表示。
  // それぞれ検索クエリ(filter)と除外(exclude)を別々に持つ（SearchWithExclude 用）。
  const [unstagedFilter, setUnstagedFilter] = useState("");
  const [stagedFilter, setStagedFilter] = useState("");
  const [conflictedFilter, setConflictedFilter] = useState("");
  const [unstagedExclude, setUnstagedExclude] = useState("");
  const [stagedExclude, setStagedExclude] = useState("");
  const [conflictedExclude, setConflictedExclude] = useState("");
  // Tree / 一覧 表示モード（§4）と、折りたたみ中フォルダ。localStorage に永続化。
  const [unstagedListMode, setUnstagedListMode] = useState<StagingListMode>(() => readListMode("unstaged"));
  const [stagedListMode, setStagedListMode] = useState<StagingListMode>(() => readListMode("staged"));
  const [collapsed, setCollapsed] = useState<CollapsedState>(() => readCollapsed());

  const listModeFor = (kind: TreeKind) => (kind === "unstaged" ? unstagedListMode : stagedListMode);
  const setListMode = (kind: TreeKind, mode: StagingListMode) => {
    if (kind === "unstaged") setUnstagedListMode(mode);
    else setStagedListMode(mode);
    writeListMode(kind, mode);
  };
  const toggleDir = (kind: TreeKind, path: string) =>
    setCollapsed((prev) => {
      const nextSet = new Set(prev[kind]);
      if (nextSet.has(path)) nextSet.delete(path);
      else nextSet.add(path);
      const next = { ...prev, [kind]: nextSet };
      writeCollapsed(next);
      return next;
    });

  /**
   * セクション（Unstaged / Staged）のフォルダを一括で畳む/展開する。
   * 折りたたみ状態は「畳んでいるフォルダの集合」で持つので、
   * 全折りたたみ＝表示中ツリーの全フォルダを詰める / 全展開＝集合を空にする。
   * localStorage への永続化は toggleDir と同じ作法。
   */
  const setAllDirsCollapsed = (kind: TreeKind, list: FileChange[], collapse: boolean) =>
    setCollapsed((prev) => {
      const nextSet = collapse
        ? collapseAllDirs(buildPathTree(list.map((f) => f.path)))
        : expandAllDirs();
      const next = { ...prev, [kind]: nextSet };
      writeCollapsed(next);
      return next;
    });

  const stagingLayout = useDefaultLayout({
    id: LAYOUT_ID_STAGING,
    panelIds: ["unstaged", "staged", "commitBox"],
    storage: layoutStorage,
  });

  const qc = useQueryClient();
  const onError = useGitErrorHandler();
  const statusQuery = useStatusQuery();
  const stagedSizeQuery = useQuery({
    queryKey: ["stagedSize", repoPath],
    queryFn: () => workspace.stagedSize(),
    enabled: repoPath !== null && (statusQuery.data?.staged.length ?? 0) > 0,
  });
  const stagedFileSizesQuery = useQuery({
    queryKey: ["stagedFileSizes", repoPath],
    queryFn: () => workspace.stagedFileSizes(),
    enabled: sizeRankingOpen && repoPath !== null,
  });
  const stagedFileSizes = useMemo(() => {
    const filter = sizeRankingFilter.trim().toLowerCase();
    return (stagedFileSizesQuery.data ?? [])
      .filter((entry) => !filter || entry.path.toLowerCase().includes(filter))
      .sort((a, b) => b.size - a.size);
  }, [stagedFileSizesQuery.data, sizeRankingFilter]);

  const clearSel = () => {
    setSel(EMPTY_SELECTION);
    setFocusedEntry(null);
  };

  // リポジトリが変わったら選択をクリア。Undo スタックは repo 固有のパスを保持する
  // ため、別 repo に持ち越すと誤った場所で recreate してしまう。ここでクリアする。
  useEffect(() => {
    setSel(EMPTY_SELECTION);
    setFocusedEntry(null);
    setCheckedConflicts(new Set());
    setUnstagedFilter("");
    setStagedFilter("");
    setConflictedFilter("");
    setUnstagedExclude("");
    setStagedExclude("");
    setConflictedExclude("");
    clearConflictUndo();
    setMessage(getCommitDraft(repoPath));
    setPendingDestructive(null);
  }, [repoPath, clearConflictUndo]);

  const invalidateAfter = () => invalidateRepoQueries(qc, repoPath);

  const status = statusQuery.data;
  // 未登録の入れ子 Git リポジトリは通常ファイルとして操作させず、RefSidebar の
  // Submodules セクションにだけ表示する。本物の submodule は embeddedRepository=false。
  const staged = (status?.staged ?? []).filter((file) => !file.embeddedRepository);
  const unstaged = (status?.unstaged ?? []).filter((file) => !file.embeddedRepository);
  const conflicted = status?.conflicted ?? [];

  // 絞り込み後の表示用リスト（§1）。行の描画・ツリー構築はこちらを使う。
  const unstagedShown = useMemo(
    () => filterFiles(unstaged, unstagedFilter, unstagedExclude),
    [unstaged, unstagedFilter, unstagedExclude],
  );
  const stagedShown = useMemo(
    () => filterFiles(staged, stagedFilter, stagedExclude),
    [staged, stagedFilter, stagedExclude],
  );
  const conflictedShown = useMemo(
    () => filterFiles(conflicted, conflictedFilter, conflictedExclude),
    [conflicted, conflictedFilter, conflictedExclude],
  );

  // 表示中リストを kind から引く（キーボード操作で使う）。描画と同じ配列を使うので
  // 「見えている順」と ↑↓ の順序が必ず一致する。
  const shownFor = (kind: ListKind): FileChange[] =>
    kind === "unstaged" ? unstagedShown : kind === "staged" ? stagedShown : conflictedShown;

  const entriesFor = (kind: ListKind): VisibleStagingEntry[] =>
    kind === "conflicted"
      ? conflictedShown.map((file) => ({ key: file.path, path: file.path, kind: "file" }))
      : visibleStagingEntries(shownFor(kind), listModeFor(kind), collapsed[kind]);

  const focusEntry = (kind: ListKind, key: string) => {
    setFocusedEntry({ kind, key });
    const scope = stagingRootRef.current?.querySelector<HTMLElement>(
      `[data-workspace-scope="${kind}"]`,
    );
    const row = scope
      ? [...scope.querySelectorAll<HTMLElement>("[data-workspace-entry]")]
        .find((entry) => entry.dataset.workspaceEntry === key)
      : undefined;
    if (row) {
      row.focus({ preventScroll: true });
      row.scrollIntoView({ block: "nearest" });
    } else {
      scope?.focus({ preventScroll: true });
    }
  };

  // Workspace フォーカスが行き先を決める枠の順序。空の枠もスコープとして残すが、
  // 行移動のフォールバックでは内容のある枠を優先する。
  const paneOrder: ListKind[] = stagingOrder === "stagedFirst"
    ? ["conflicted", "staged", "unstaged"]
    : ["conflicted", "unstaged", "staged"];
  const availablePanes = () => paneOrder.filter((kind) => shownFor(kind).length > 0);

  const revealFileForKeyboard = (kind: ListKind, path: string) => {
    // 選択＝差分ペインの表示対象も更新する（クリック時と同じ）。
    selectFile(path, { kind });
  };

  const moveVisibleEntry = (delta: number, extend: boolean, focusedKind: ListKind | undefined) => {
    const kind = focusedKind ?? focusedEntry?.kind ?? sel.kind ?? availablePanes()[0];
    if (!kind) return;
    const entries = entriesFor(kind);
    if (entries.length === 0) return;
    const active = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>("[data-workspace-entry]")
      ?.dataset.workspaceEntry;
    const currentKey = active && entries.some((entry) => entry.key === active)
      ? active
      : focusedEntry?.kind === kind && entries.some((entry) => entry.key === focusedEntry.key)
        ? focusedEntry.key
        : sel.kind === kind && sel.anchor && entries.some((entry) => entry.key === sel.anchor)
          ? sel.anchor
          : null;
    const currentIndex = currentKey ? entries.findIndex((entry) => entry.key === currentKey) : -1;
    const from = currentIndex >= 0 ? currentIndex : delta > 0 ? -1 : entries.length;
    const nextIndex = Math.min(entries.length - 1, Math.max(0, from + delta));
    const next = entries[nextIndex];
    if (!next) return;
    const selectionAnchor = extend && sel.kind === kind && sel.anchor
      ? entries.findIndex((entry) => entry.key === sel.anchor)
      : -1;
    const anchorIndex = !extend
      ? nextIndex
      : selectionAnchor >= 0 ? selectionAnchor : currentIndex >= 0 ? currentIndex : nextIndex;
    const [lo, hi] = anchorIndex < nextIndex ? [anchorIndex, nextIndex] : [nextIndex, anchorIndex];
    const paths = entries.slice(lo, hi + 1).filter((entry) => entry.kind === "file").map((entry) => entry.path);
    if (next.kind === "file") {
      setSel({
        kind,
        paths: new Set(paths),
        anchor: extend && sel.kind === kind && sel.anchor && !sel.anchor.startsWith("dir:") ? sel.anchor : next.path,
      });
      revealFileForKeyboard(kind, next.path);
    } else if (!extend) {
      setSel({ kind, paths: new Set(), anchor: null });
    }
    focusEntry(kind, next.key);
  };

  const moveTreeHorizontal = (key: "ArrowLeft" | "ArrowRight", focusedKind: ListKind | undefined): boolean => {
    const kind = focusedKind ?? focusedEntry?.kind;
    if (!kind || kind === "conflicted" || listModeFor(kind) !== "tree") return false;
    const entries = entriesFor(kind);
    const activeKey = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>("[data-workspace-entry]")
      ?.dataset.workspaceEntry ?? (focusedEntry?.kind === kind ? focusedEntry.key : null);
    if (!activeKey) return false;
    const index = entries.findIndex((entry) => entry.key === activeKey);
    if (index < 0) return false;
    const current = entries[index];
    const collapsedSet = collapsed[kind];
    const action = treeArrowAction(key, current.kind === "dir", !collapsedSet.has(current.path));
    if (action === "expand") {
        toggleDir(kind, current.path);
        focusEntry(kind, current.key);
        return true;
    }
    if (action === "child") {
      const child = entries[index + 1];
      if (child && child.path.startsWith(`${current.path}/`)) {
        if (child.kind === "file") {
          setSel({ kind, paths: new Set([child.path]), anchor: child.path });
          revealFileForKeyboard(kind, child.path);
        }
        focusEntry(kind, child.key);
        return true;
      }
      return false;
    }
    if (action === "collapse") {
      toggleDir(kind, current.path);
      focusEntry(kind, current.key);
      return true;
    }
    if (action === "parent") {
      const parent = entries.slice(0, index).reverse().find((entry) =>
        entry.kind === "dir" && current.path.startsWith(`${entry.path}/`),
      );
      if (parent) {
        focusEntry(kind, parent.key);
        return true;
      }
    }
    return false;
  };

  /** Enter: Unstaged なら stage、Staged なら unstage（選択中すべて）。 */
  const applyEnter = () => {
    if (busy) return;
    const kind = sel.kind;
    if (!kind) return;
    if (focusedEntry?.kind === kind && focusedEntry.key.startsWith("dir:")) return;
    const paths = shownFor(kind)
      .map((f) => f.path)
      .filter((p) => sel.paths.has(p));
    if (paths.length === 0) return;
    if (kind === "unstaged") stageMutation.mutate(paths);
    else if (kind === "staged") unstageMutation.mutate(paths);
    // conflicted は Enter の意味が一つに決まらない（ours/theirs/両方）ので何もしない。
  };

  /**
   * Staging のキーボード操作。
   *  ↑↓ = フォーカス移動 / Shift+↑↓ = 範囲選択 / Enter = Stage・Unstage /
   *  Ctrl+Shift+矢印 = workspace フックによる枠移動。
   *
   * 入力欄（フィルタ・コミットメッセージ）や Monaco の中では何もしない。
   * そこで矢印を奪うとテキスト編集が壊れるため、対象を見て早期 return する。
   */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as Node | null;
      if (!stagingRootRef.current || !target || !stagingRootRef.current.contains(target)) return;
      const el = e.target as HTMLElement | null;
      if (
        el?.closest(
          ".monaco-editor, input, textarea, select, [contenteditable=''], [contenteditable='true'], [data-panel-resize-handle-enabled]",
        )
      ) {
        return;
      }
      // モーダルが開いている間は、そちらのキー操作を優先する。
      if (document.querySelector(".modal.modal-open")) return;

      const scope = el?.closest<HTMLElement>("[data-workspace-scope]");
      const name = scope?.dataset.workspaceScope;
      const focusedKind = name === "staged" || name === "unstaged" || name === "conflicted" ? name : undefined;
      if ((e.key === "ArrowLeft" || e.key === "ArrowRight") &&
          !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey &&
          moveTreeHorizontal(e.key, focusedKind)) {
        e.preventDefault();
        return;
      }
      if ((e.key === "ArrowUp" || e.key === "ArrowDown") && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        moveVisibleEntry(e.key === "ArrowDown" ? 1 : -1, e.shiftKey, focusedKind);
        return;
      }
      if (e.key === "Enter" && !e.ctrlKey && !e.metaKey && !e.altKey &&
          (!focusedKind || focusedKind === sel.kind)) {
        e.preventDefault();
        applyEnter();
      }
    };
    // resize handle がフォーカスを持つ間は react-resizable-panels 自身が矢印キーを使う。
    // capture で先に除外し、Staging の選択移動とパネルサイズ変更を混在させない。
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
    // sel / 表示リスト / busy が変わると挙動が変わるので依存に入れる。
  });

  // §2: リポジトリルート + repo 相対パスから絶対パスを作り、OS のファイルマネージャで
  // フォルダを開いて当該ファイルを選択表示する。失敗（削除済み等）は握り潰す。
  const revealFile = (path: string) => {
    if (!repoPath) return;
    void revealItemInDir(joinPath(repoPath, path)).catch(() => {});
  };

  // §2: 作業ツリーのファイルをアプリケーションで開く（右クリック「プログラムで開く」）。
  // repo 相対パスをルートと結合して絶対パスにし、app=null で OS 既定・app=exe で指定アプリ。
  // 失敗（存在しない exe / 起動失敗）は onError で既存のエラー UX（生メッセージ表示）に流す。
  const openWithApp = (path: string, app: string | null) => {
    if (!repoPath) return;
    void workspace.openPathWith(joinPath(repoPath, path), app).catch(onError);
  };

  const addAppViaDialog = () => void registerOpenWithApp().catch(onError);

  // マージ進行中か（MERGE_HEAD 検出）。競合0件でもマージ確定前は true。
  // 競合が0件になっても「マーカー再生成」の復元導線を残すため、セクションの表示条件に使う。
  const mergeInProgressQuery = useQuery({
    queryKey: ["mergeInProgress", repoPath],
    queryFn: () => workspace.mergeInProgress(),
    enabled: repoPath !== null,
  });
  const mergeInProgress = mergeInProgressQuery.data ?? false;

  // 進行中マージの ours/theirs 実名（ボタンラベル用）。競合があるか、マージ進行中なら引く
  // （0件でも ours/theirs 名を解決済み表示やマーカー再生成の文言に出す）。
  const conflictSidesQuery = useQuery({
    queryKey: ["conflictSides", repoPath],
    queryFn: () => workspace.conflictSides(),
    enabled: repoPath !== null && (conflicted.length > 0 || mergeInProgress),
  });
  const oursName = conflictSidesQuery.data?.ours ?? "ours";
  const theirsName = conflictSidesQuery.data?.theirs ?? "theirs";
  const oursLabel = truncateName(oursName);
  const theirsLabel = truncateName(theirsName);
  const oursTitle = tr("stagingView.resolveWithCurrentBranchOurs", oursName);
  const theirsTitle = tr("stagingView.resolveWithTheirs", theirsName);

  // Undo スタックへ積む説明文。ボタンラベルより明示的なフォールバック
  // （ours=「現在のブランチ」/ theirs=「相手」）を使う。
  const describeResolve = (paths: string[], choice: "ours" | "theirs" | "both"): string => {
    const sides = conflictSidesQuery.data;
    const label =
      choice === "ours"
        ? (sides?.ours ?? tr("stagingView.currentBranch"))
        : choice === "theirs"
          ? (sides?.theirs ?? tr("stagingView.theirs"))
          : tr("conflictRow.both");
    return conflictResolutionDescription(paths, label);
  };

  // 失敗時もエラーバナーに出すだけでなく status/log/branches 等を再検証する。
  // stage/unstage/discard/delete/commit は git 呼び出しが失敗（例外）した場合でも
  // 部分的にワーキングツリーへ影響し得るため、onSuccess だけで invalidate すると
  // 失敗パスでは古いキャッシュのまま = ファイル一覧が実態と食い違って
  // 「何も起きていないように見える」ことがある。onError でも必ず invalidate する
  // ことで、centerView が "commit"（detail のみ）でも "both"（履歴の split
  // ビュー、下段に同じ StagingView が出る）でも同じ経路（invalidateRepoQueries）
  // で status/log/branches/headCommit/commitCount 等がまとめて再取得され、
  // WIP ファイル一覧とグラフの WIP 行が同じように追従する（centerView 分岐なし）。
  const onMutationError = (err: unknown) => {
    onError(err);
    invalidateAfter();
  };

  const stageMutation = useMutation({
    mutationFn: (paths: string[]) => workspace.stage(paths),
    onSuccess: invalidateAfter,
    onError: onMutationError,
  });
  const stageAllMutation = useMutation({
    mutationFn: () => workspace.stageAll(),
    onSuccess: invalidateAfter,
    onError: onMutationError,
  });
  const unstageMutation = useMutation({
    mutationFn: (paths: string[]) => workspace.unstage(paths),
    onSuccess: invalidateAfter,
    onError: onMutationError,
  });
  const unstageAllMutation = useMutation({
    mutationFn: () => workspace.unstageAll(),
    onSuccess: invalidateAfter,
    onError: onMutationError,
  });
  const discardMutation = useMutation({
    mutationFn: (paths: string[]) => workspace.discard(paths),
    onSuccess: invalidateAfter,
    onError: onMutationError,
  });
  const deleteMutation = useMutation({
    mutationFn: (paths: string[]) => workspace.deleteUntracked(paths),
    onSuccess: invalidateAfter,
    onError: onMutationError,
  });
  // commit は「isPending の間だけ Committing... を表示し、成功/失敗いずれの settle
  // でも isPending は自動的に false に戻る」という useMutation 標準の保証に乗っている
  // （centerView や表示位置に関わらず、button の label はこの commitMutation
  // インスタンス自身の状態を直接読むため、他のビューの再レンダーに引きずられて
  // 固まることはない）。それでも「コミットしたのに一覧が動かない」ように見える
  // ケースを潰すため、成功時はメッセージ/amend をクリアして invalidate、失敗時も
  // （メッセージは残しつつ）invalidate してエラーを surfaces する。
  const commitMutation = useMutation({
    mutationFn: () => workspace.commit({ message, amend }),
    onSuccess: () => {
      setMessage("");
      setCommitDraft(repoPath, "");
      setAmend(false);
      // マージがコミットされると recreateConflict は効かなくなる（もう戻せない）。
      clearConflictUndo();
      invalidateAfter();
    },
    onError: onMutationError,
  });

  // ── コンフリクト解決（§7）──
  // 解決が成功したら、その操作で解決したパス群を 1 エントリとして Undo スタックへ積む
  // （onSuccess の第 2 引数 = mutate に渡した paths）。1 ユーザー操作 = 1 push。
  const resolveOursMutation = useMutation({
    mutationFn: (paths: string[]) => workspace.resolveOurs(paths),
    onSuccess: (_data, paths) => {
      pushConflictResolution(paths, describeResolve(paths, "ours"));
      invalidateAfter();
    },
    onError,
  });
  const resolveTheirsMutation = useMutation({
    mutationFn: (paths: string[]) => workspace.resolveTheirs(paths),
    onSuccess: (_data, paths) => {
      pushConflictResolution(paths, describeResolve(paths, "theirs"));
      invalidateAfter();
    },
    onError,
  });
  const resolveBothMutation = useMutation({
    mutationFn: (paths: string[]) => resolveBothForPaths(paths),
    onSuccess: (_data, paths) => {
      pushConflictResolution(paths, describeResolve(paths, "both"));
      invalidateAfter();
    },
    onError,
  });
  const recreateMutation = useMutation({
    mutationFn: (paths: string[]) => workspace.recreateConflict(paths),
    onSuccess: invalidateAfter,
    onError,
  });
  // グローバル Undo: 選んだ解決を recreateConflict で差し戻す。成功したらその
  // エントリをスタックから取り除き、status を含む repo クエリを invalidate
  //（ファイルが再び conflicted で現れる）。失敗（例: マージ確定済みで戻せない）は
  // エラー表示のうえスタックをクリアして、押しても失敗し続ける Undo を残さない。
  const undoMutation = useMutation({
    mutationFn: (v: { paths: string[]; index: number }) => workspace.recreateConflict(v.paths),
    onSuccess: (_data, v) => {
      removeConflictResolutionAt(v.index);
      invalidateAfter();
    },
    onError: (err) => {
      onError(err);
      clearConflictUndo();
    },
  });

  const conflictBusy =
    resolveOursMutation.isPending ||
    resolveTheirsMutation.isPending ||
    resolveBothMutation.isPending ||
    recreateMutation.isPending ||
    undoMutation.isPending;

  /** 「戻せる操作」リストの 1 行を元に戻す（非反転スタック上の index を recreate）。 */
  const undoEntry = (entry: ConflictUndoEntry, realIndex: number) => {
    if (undoMutation.isPending) return;
    undoMutation.mutate({ paths: entry.paths, index: realIndex });
  };

  // スタックが空になったらポップオーバーも閉じる（repo 変更・全件戻し・コミット後など）。
  useEffect(() => {
    if (conflictUndoStack.length === 0) setUndoMenuOpen(false);
  }, [conflictUndoStack.length]);

  // Ctrl+Z / Cmd+Z で「戻せる操作」ポップオーバーを開く（＝盲目的に戻すのではなく
  // 一覧を出す）。編集要素（input/textarea/contenteditable/Monaco エディタ内）では
  // 通常のテキスト Undo を奪わないよう無視し、実際に処理したときだけ preventDefault する。
  // スタックが空なら何もしない（＝「戻せるものは無い」ことが一覧の不在で伝わる）。
  useEffect(() => {
    const isEditableTarget = (el: EventTarget | null): boolean => {
      if (!(el instanceof HTMLElement)) return false;
      const tag = el.tagName;
      return (
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        el.isContentEditable ||
        el.closest("[contenteditable]") !== null ||
        el.closest(".monaco-editor") !== null
      );
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return;
      if (e.key !== "z" && e.key !== "Z") return;
      if (isEditableTarget(e.target)) return;
      if (useAppStore.getState().conflictUndoStack.length === 0) return;
      e.preventDefault();
      setUndoMenuOpen(true);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const busy =
    stageMutation.isPending ||
    stageAllMutation.isPending ||
    unstageMutation.isPending ||
    unstageAllMutation.isPending ||
    discardMutation.isPending ||
    deleteMutation.isPending ||
    conflictBusy;

  const allConflictPaths = conflicted.map((f) => f.path);
  const selectedConflictPaths = conflicted
    .filter((f) => checkedConflicts.has(f.path))
    .map((f) => f.path);
  // 「マーカー再生成」の対象: 競合が残っていれば全競合、0件（解決済み）なら Undo スタックに
  // 記録された解決済みパスを再生成対象にする（マージ中のみ recreateConflict が有効）。
  const resolvedPaths = [...new Set(conflictUndoStack.flatMap((e) => e.paths))];
  const recreatePaths = conflicted.length > 0 ? allConflictPaths : resolvedPaths;

  /** choice に対応する mutation を実行。 */
  const runConflict = (choice: ConflictChoice, paths: string[]) => {
    if (paths.length === 0) return;
    const mutation =
      choice === "ours"
        ? resolveOursMutation
        : choice === "theirs"
          ? resolveTheirsMutation
          : choice === "both"
            ? resolveBothMutation
            : recreateMutation;
    mutation.mutate(paths);
  };

  /** per-file アクション（単一パス・即実行、確認なし。元に戻す=recreate で復元可能）。 */
  const perFileConflict = (choice: ConflictChoice, path: string) => {
    runConflict(choice, [path]);
  };

  /** バルクアクション（all / selected）は確認ダイアログを挟む。 */
  const requestBulk = (choice: ConflictChoice, scope: "all" | "selected") => {
    const paths = scope === "all" ? allConflictPaths : selectedConflictPaths;
    if (paths.length === 0) return;
    setPendingResolve({ choice, paths, scope });
  };

  const toggleConflictCheck = (path: string) => {
    setCheckedConflicts((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const choiceLabel = (choice: ConflictChoice): string => {
    switch (choice) {
      case "ours":
        return `「${oursName}」(ours)`;
      case "theirs":
        return `「${theirsName}」(theirs)`;
      case "both":
        return tr("conflictRow.both");
      case "recreate":
        return tr("stagingView.regenerateConflictMarkers");
    }
  };

  const isSelected = (kind: ListKind, path: string) =>
    sel.kind === kind && sel.paths.has(path);

  /** クリック（修飾キーで複数選択）。diff プレビューはクリックしたファイル。 */
  const clickRow = (kind: ListKind, path: string, list: FileChange[], e: React.MouseEvent) => {
    setSel((prev) => {
      if (e.shiftKey && prev.kind === kind && prev.anchor) {
        const a = list.findIndex((f) => f.path === prev.anchor);
        const b = list.findIndex((f) => f.path === path);
        if (a >= 0 && b >= 0) {
          const [lo, hi] = a < b ? [a, b] : [b, a];
          return { kind, paths: new Set(list.slice(lo, hi + 1).map((f) => f.path)), anchor: prev.anchor };
        }
      }
      if (e.ctrlKey || e.metaKey) {
        if (prev.kind === kind) {
          const paths = new Set(prev.paths);
          if (paths.has(path)) paths.delete(path);
          else paths.add(path);
          return { kind, paths, anchor: path };
        }
        return { kind, paths: new Set([path]), anchor: path };
      }
      return { kind, paths: new Set([path]), anchor: path };
    });
    selectFile(path, { kind });
  };

  /** アクション対象のパス群: 行が現在の選択に含まれるなら選択全体、そうでなければ単一。 */
  const pathsFor = (kind: ListKind, path: string): string[] =>
    sel.kind === kind && sel.paths.has(path) && sel.paths.size > 0
      ? [...sel.paths]
      : [path];

  const run = (mutation: { mutate: (p: string[]) => void }, kind: ListKind, path: string) => {
    mutation.mutate(pathsFor(kind, path));
    clearSel();
  };

  /**
   * 破棄/削除は即実行せず、対象 repo とパス一覧を固定して確認する。
   * 混在選択ではクリックした操作に適合する種類だけを残す（discard=tracked、
   * delete=untracked）。対象が空なら、確認ダイアログも mutation も発生させない。
   */
  const requestDestructive = (action: DestructiveAction, path: string) => {
    if (!repoPath) return;
    const paths = destructivePaths(action, path, pathsFor("unstaged", path), unstaged);
    if (paths.length === 0) return;
    setPendingDestructive({ action, repoPath, paths: [...paths] });
  };

  const confirmDestructive = (pending: PendingDestructiveAction) => {
    // repo 切替の effect がまだ走っていない瞬間も含め、確認直前に store の現在値を
    // 再検証する。別 repo なら凍結したパスを絶対に新しい repo へ渡さない。
    const currentRepo = useAppStore.getState().repoPath;
    setPendingDestructive(null);
    if (!isDestructiveRepoCurrent(pending.repoPath, currentRepo)) return;
    // A refresh may have changed a file's status while the dialog was open.
    // Never apply a confirmation to a different set of files.
    const valid = destructivePaths(pending.action, pending.paths[0], pending.paths, unstaged);
    if (valid.length !== pending.paths.length) return;
    const mutation = pending.action === "discard" ? discardMutation : deleteMutation;
    mutation.mutate(pending.paths);
    clearSel();
  };

  /** 1 ファイル行（フラット / ツリー共通）。ツリー時は indent/displayName を渡す。 */
  const renderFileRow = (
    kind: TreeKind,
    f: FileChange,
    list: FileChange[],
    tree?: { indent: number; displayName: string },
  ) => (
    <FileRow
      key={f.path}
      file={f}
      side={kind}
      active={isSelected(kind, f.path)}
      batchCount={pathsFor(kind, f.path).length}
      repoPath={repoPath}
      indent={tree?.indent}
      displayName={
        f.embeddedRepository
          ? tr("stagingView.unregisteredGitRepository", tree?.displayName ?? f.path)
          : tree?.displayName
      }
      onSelect={(e) => clickRow(kind, f.path, list, e)}
      onStage={
        kind === "unstaged" && !f.embeddedRepository
          ? () => run(stageMutation, kind, f.path)
          : undefined
      }
      onUnstage={kind === "staged" ? () => run(unstageMutation, kind, f.path) : undefined}
      onDiscard={kind === "unstaged" && !f.embeddedRepository ? () => requestDestructive("discard", f.path) : undefined}
      onDelete={kind === "unstaged" && !f.embeddedRepository ? () => requestDestructive("delete", f.path) : undefined}
      onEdit={kind === "unstaged" && !f.embeddedRepository ? () => openEditFile(f.path) : undefined}
      onHistory={() => openFileHistory(f.path)}
      workspaceEntry={f.path}
      workspaceSelected={focusedEntry?.kind === kind && focusedEntry.key === f.path}
      onWorkspaceFocus={() => setFocusedEntry({ kind, key: f.path })}
      onReveal={() => revealFile(f.path)}
      onOpenWith={(app) => openWithApp(f.path, app)}
      onAddOpenWithApp={() => void addAppViaDialog()}
      busy={busy}
    />
  );

  /** セクションのファイル行を listMode に応じてフラット or ツリーで描画する（§4）。 */
  const renderFileList = (kind: TreeKind, list: FileChange[]): ReactNode[] => {
    if (listModeFor(kind) === "flat") return list.map((f) => renderFileRow(kind, f, list));

    const tree = buildPathTree(list.map((f) => f.path));
    const fileByPath = new Map(list.map((f) => [f.path, f]));
    const collapsedSet = collapsed[kind];
    const rows: ReactNode[] = [];
    const walk = (nodes: TreeNode[], depth: number) => {
      for (const node of nodes) {
        if (node.kind === "dir") {
          const isCollapsed = collapsedSet.has(node.path);
          // フォルダ配下の全ファイルを 1 操作で stage(unstaged 側) / unstage(staged 側)。
          const leafPaths = collectLeafPaths(node);
          rows.push(
            <FolderRow
              key={`dir:${node.path}`}
              node={node}
              depth={depth}
              kind={kind}
              isCollapsed={isCollapsed}
              leafPaths={leafPaths}
              busy={busy}
              repoPath={repoPath}
              onToggle={(e) => {
                // Alt(Option)+click: このフォルダ配下の全フォルダをまとめて畳む/展開する
                // （通常クリック=このフォルダ単体のトグル、との違いは applyAltFolderToggle 参照）。
                if (e.altKey) {
                  setCollapsed((prev) => {
                    const next = { ...prev, [kind]: applyAltFolderToggle(prev[kind], node) };
                    writeCollapsed(next);
                    return next;
                  });
                  return;
                }
                toggleDir(kind, node.path);
              }}
              onBulk={() => {
                const actionablePaths = leafPaths.filter(
                  (path) => !fileByPath.get(path)?.embeddedRepository,
                );
                if (actionablePaths.length === 0) return;
                if (kind === "unstaged") stageMutation.mutate(actionablePaths);
                else unstageMutation.mutate(actionablePaths);
              }}
              workspaceSelected={focusedEntry?.kind === kind && focusedEntry.key === `dir:${node.path}`}
              onWorkspaceFocus={() => setFocusedEntry({ kind, key: `dir:${node.path}` })}
            />,
          );
          if (!isCollapsed) walk(node.children, depth + 1);
        } else {
          const f = fileByPath.get(node.path);
          if (f) rows.push(renderFileRow(kind, f, list, { indent: depth, displayName: node.name }));
        }
      }
    };
    walk(tree, 0);
    return rows;
  };

  /**
   * セクションの絞り込み入力（§1）＋ 任意で Tree/一覧 トグル（§4）。
   * 折りたたみ式の SearchWithExclude（検索 + 除外）を使う。regex はステージングでは出さない。
   */
  const sectionControls = (
    kind: TreeKind,
    filter: string,
    setFilter: (v: string) => void,
    exclude: string,
    setExclude: (v: string) => void,
    withToggle: boolean,
  ) => (
    <div className="flex shrink-0 items-start gap-1 border-b border-base-300 bg-base-100 px-2 py-0.5">
      <SearchWithExclude
        className="flex-1"
        query={filter}
        onQueryChange={setFilter}
        exclude={exclude}
        onExcludeChange={setExclude}
        placeholder={tr("stagingView.filterByPath")}
        excludePlaceholder={tr("stagingView.excludeEGTestSnap")}
        ariaLabel={tr("stagingView.filterByPath2")}
      />
      {withToggle && (
        <div className="join shrink-0">
          <button
            type="button"
            aria-pressed={listModeFor(kind) === "tree"}
            className={`join-item btn btn-xs ${
              listModeFor(kind) === "tree" ? "btn-primary" : "btn-ghost border border-base-300"
            }`}
            title={tr("stagingView.groupByFolder")}
            onClick={() => setListMode(kind, "tree")}
          >
            {tr("files.tree")}
          </button>
          <button
            type="button"
            aria-pressed={listModeFor(kind) === "flat"}
            className={`join-item btn btn-xs ${
              listModeFor(kind) === "flat" ? "btn-primary" : "btn-ghost border border-base-300"
            }`}
            title={tr("stagingView.showAsAFlatList")}
            onClick={() => setListMode(kind, "flat")}
          >
            {tr("stagingView.list")}
          </button>
        </div>
      )}
    </div>
  );

  const sectionHeader = (title: string, count: number, action?: React.ReactNode) => (
    <div className="flex items-center justify-between border-y border-base-300 bg-base-200 px-2 py-0.5 text-[0.65rem] font-semibold uppercase tracking-wide">
      <span className="flex items-center gap-1.5 opacity-80">
        {title}
        <span className="badge badge-xs badge-neutral">{count}</span>
      </span>
      <div className="text-primary">{action}</div>
    </div>
  );

  // グローバル Undo。conflicted があればセクションヘッダーに、無ければ下のスリムバーに
  // 「戻せる操作 ▾」トリガーを出す。スタックが空なら描画しない。両方の表示条件は排他的
  //（conflicted>0 か ===0 か）なので、開閉状態 undoMenuOpen は片方だけに効く。
  const undoMenu =
    conflictUndoStack.length > 0 ? (
      <ConflictUndoMenu
        stack={conflictUndoStack}
        open={undoMenuOpen}
        setOpen={setUndoMenuOpen}
        undoing={undoMutation.isPending}
        onUndo={undoEntry}
      />
    ) : null;

  return (
    <div
      ref={stagingRootRef}
      data-workspace-scope="staging"
      role="region"
      aria-label={tr("stagingView.staging")}
      tabIndex={-1}
      className="flex min-h-0 flex-1 flex-col overflow-hidden"
    >
      {/* ペイン先頭に Fetch/Pull/Push。「commit」ビュー（detail のみ）ではグラフ
          ヘッダーが見えないため、コミット後もここから push できるようにする。
          「both」（履歴）ビューではグラフパネル側に同じ内容の SyncActions/＋ブランチ
          が既に出ているため、ここで重ねて出すと同一ツールバーが上下で二重に見える。
          そのため centerView==="commit" の時だけ描画する（history=both では隠す）。 */}
      {/* 並び順はグラフ側ツールバー（CommitGraphPanel）と揃える: Fetch Pull Push ＋ ブランチ
          （グラフ側はこの後ろにさらに 🔍 検索が付くが、commit 側に検索は無いので rightSlot 無し）。
          共通の GitOpsToolbar に集約。 */}
      {centerView === "commit" && <GitOpsToolbar />}

      {/* Conflicted / マージ進行中セクション（先頭・高さ制限・固定表示）。
          競合が0件でもマージ進行中なら残し、[マーカー再生成] の復元導線を保つ。
          commit/reset/abort で HEAD が動きマージが終わると mergeInProgress が false になり
          セクションごと消える。 */}
      {(conflicted.length > 0 || mergeInProgress) && (
        <div
          data-workspace-scope="conflicted"
          role="region"
          aria-label={tr("stage.conflicted")}
          className="flex max-h-44 shrink-0 flex-col overflow-hidden"
        >
          {/* 上段: ラベル+件数 ............ [マーカー再生成] [戻せる操作▾] */}
          <div className="flex items-center justify-between border-y border-base-300 bg-base-200 px-2 py-0.5 text-[0.65rem] font-semibold uppercase tracking-wide opacity-80">
            <span className="flex items-center gap-1.5">
              {tr("stage.conflicted")}
              <span className="badge badge-xs badge-neutral">{conflicted.length}</span>
            </span>
            <div className="flex items-center gap-0.5">
              <button
                type="button"
                className="btn btn-xs btn-ghost normal-case"
                disabled={busy || recreatePaths.length === 0}
                title={tr("stagingView.undoResolutionAndRegenerateConflictMarkers")}
                onClick={() => {
                  if (recreatePaths.length > 0)
                    setPendingResolve({ choice: "recreate", paths: recreatePaths, scope: "all" });
                }}
              >
                {tr("stagingView.regenerateMarkers")}
              </button>
              {undoMenu}
            </div>
          </div>

          {/* 下段: 「解決 :」＋ ours/theirs/both（競合が残っている時）／解決済み表示（0件時）。 */}
          <div className="flex flex-wrap items-center gap-1 border-b border-base-300 bg-base-100 px-2 py-1 text-[0.7rem]">
            {conflicted.length > 0 ? (
              <>
                <span className="shrink-0 opacity-70">{tr("stagingView.resolved")}</span>
                <button
                  type="button"
                  className="btn btn-xs btn-ghost normal-case"
                  disabled={busy}
                  title={tr("stagingView.allFiles", oursTitle)}
                  onClick={() => requestBulk("ours", "all")}
                >
                  {oursLabel}
                </button>
                <button
                  type="button"
                  className="btn btn-xs btn-ghost normal-case"
                  disabled={busy}
                  title={tr("stagingView.allFiles", theirsTitle)}
                  onClick={() => requestBulk("theirs", "all")}
                >
                  {theirsLabel}
                </button>
                <button
                  type="button"
                  className="btn btn-xs btn-ghost normal-case"
                  disabled={busy}
                  title={tr("stagingView.resolveAllFilesByAcceptingBoth")}
                  onClick={() => requestBulk("both", "all")}
                >
                  {tr("conflictRow.both")}
                </button>
              </>
            ) : (
              <span className="opacity-80">
                {tr("stagingView.allConflictsResolvedCommitToFinish")}
              </span>
            )}
          </div>
          {/* 複数選択に何かチェックされていれば「選択に適用」バーを出す。 */}
          {selectedConflictPaths.length > 0 && (
            <div className="flex flex-wrap items-center gap-0.5 border-b border-base-300 bg-base-200/60 px-2 py-0.5 text-[0.65rem]">
              <span className="mr-1 opacity-70">{tr("stagingView.applyToItems", selectedConflictPaths.length)}</span>
              <button
                type="button"
                className="btn btn-xs btn-ghost normal-case"
                disabled={busy}
                title={tr("stagingView.selectedFiles", oursTitle)}
                onClick={() => requestBulk("ours", "selected")}
              >
                {oursLabel}
              </button>
              <button
                type="button"
                className="btn btn-xs btn-ghost normal-case"
                disabled={busy}
                title={tr("stagingView.selectedFiles", theirsTitle)}
                onClick={() => requestBulk("theirs", "selected")}
              >
                {theirsLabel}
              </button>
              <button
                type="button"
                className="btn btn-xs btn-ghost normal-case"
                disabled={busy}
                onClick={() => requestBulk("both", "selected")}
              >
                {tr("conflictRow.both")}
              </button>
              <button
                type="button"
                className="btn btn-xs btn-ghost normal-case"
                disabled={busy}
                title={tr("stagingView.undoResolutionForSelectedFilesAnd")}
                onClick={() => requestBulk("recreate", "selected")}
              >
                {tr("stagingView.regenerateMarkers")}
              </button>
              <button
                type="button"
                className="btn btn-xs btn-ghost ml-auto"
                disabled={busy}
                onClick={() => setCheckedConflicts(new Set())}
              >
                {tr("stagingView.clearSelection")}
              </button>
            </div>
          )}
          {conflicted.length > 1 &&
            sectionControls(
              "unstaged",
              conflictedFilter,
              setConflictedFilter,
              conflictedExclude,
              setConflictedExclude,
              false,
            )}
          <div className="overflow-y-auto">
            {conflictedShown.map((f) => (
              <ConflictRow
                key={f.path}
                file={f}
                active={isSelected("conflicted", f.path)}
                checked={checkedConflicts.has(f.path)}
                onToggleCheck={() => toggleConflictCheck(f.path)}
                onSelect={(e) => clickRow("conflicted", f.path, conflictedShown, e)}
                oursLabel={oursLabel}
                theirsLabel={theirsLabel}
                oursTitle={oursTitle}
                theirsTitle={theirsTitle}
                onOurs={() => perFileConflict("ours", f.path)}
                onTheirs={() => perFileConflict("theirs", f.path)}
                onBoth={() => perFileConflict("both", f.path)}
                onEdit={() => openEditFile(f.path)}
                onHistory={() => openFileHistory(f.path)}
                workspaceEntry={f.path}
                workspaceSelected={focusedEntry?.kind === "conflicted" && focusedEntry.key === f.path}
                onWorkspaceFocus={() => setFocusedEntry({ kind: "conflicted", key: f.path })}
                repoPath={repoPath}
                onReveal={() => revealFile(f.path)}
                busy={busy}
              />
            ))}
            {conflicted.length > 0 && conflictedShown.length === 0 && (
              <p className="px-2 py-1 text-[0.65rem] opacity-50">{tr("quickOpenPalette.noMatchingFiles")}</p>
            )}
          </div>
        </div>
      )}

      {/* Unstaged ｜ Staged ｜ CommitBox: 縦方向にドラッグでリサイズ可能な 3 パネル
          （高さは localStorage に永続化）。コミットメッセージ欄も他の 2 パネルと同じ
          Separator ドラッグでリサイズする（textarea 自身の native resize は使わない —
          「下端ハンドルを掴むと上に伸びる」native resize の挙動が直感に反するため）。
          Unstaged/Staged の上下入れ替えは設定（stagingOrder）で切り替え可能。
          react-resizable-panels は defaultLayout をパネル id で引くため、
          useDefaultLayout の panelIds 配列（ストレージキー・初期サイズ配分に使う）は
          常に固定順のままにし、ここでは JSX 上の描画順だけを入れ替えれば良い。 */}
      <Group
        orientation="vertical"
        defaultLayout={stagingLayout.defaultLayout}
        onLayoutChanged={stagingLayout.onLayoutChanged}
        className="min-h-0 flex-1"
      >
        {(() => {
          // 拡大ボタンは「上段に表示されているパネル」の右上に出す（stagingOrder に追従）。
          // Unstaged/Staged を入れ替えても押し間違えないようにするための配置ルール。
          const unstagedIsTop = stagingOrder !== "stagedFirst";
          const expandButton = (
            <button
              type="button"
              className="btn btn-xs btn-ghost"
              title={tr("stagingView.expandStagingView")}
              onClick={() => setStagingModalOpen(true)}
            >
              {tr("monacoDiffView.zoomIn")}
            </button>
          );

          const unstagedPanel = (
            <Panel
              key="unstaged"
              id="unstaged"
              data-workspace-scope="unstaged"
              role="region"
              aria-label={tr("stage.unstaged")}
              defaultSize={40}
              minSize={12}
              className="flex min-h-0 min-w-0 flex-col"
            >
              {sectionHeader(
                tr("stage.unstaged"),
                unstaged.length,
                <div className="flex items-center gap-1">
                  {unstaged.length > 0 && (
                    <button
                      type="button"
                      className="btn btn-xs btn-ghost"
                      disabled={busy}
                      onClick={() => stageAllMutation.mutate()}
                    >
                      {tr("stage.stageAll")}
                    </button>
                  )}
                  {/* フォルダの一括開閉。ツリー表示のときだけ意味があるので flat では出さない。 */}
                  {unstagedListMode === "tree" && unstagedShown.length > 0 && (
                    <TreeExpandButtons
                      label={tr("stage.unstaged")}
                      disabled={busy}
                      onCollapseAll={() => setAllDirsCollapsed("unstaged", unstagedShown, true)}
                      onExpandAll={() => setAllDirsCollapsed("unstaged", unstagedShown, false)}
                    />
                  )}
                  {unstagedIsTop && expandButton}
                </div>,
              )}
              {(unstaged.length > 0 || unstagedFilter || unstagedExclude) &&
                sectionControls(
                  "unstaged",
                  unstagedFilter,
                  setUnstagedFilter,
                  unstagedExclude,
                  setUnstagedExclude,
                  true,
                )}
              <VirtualizedStagingRows
                rows={renderFileList("unstaged", unstagedShown)}
                focusKey={focusedEntry?.kind === "unstaged" ? focusedEntry.key : null}
                empty={
                  unstaged.length === 0 ? (
                    <p className="px-2 py-1 text-[0.65rem] opacity-50">{tr("stagingView.noUnstagedChanges")}</p>
                  ) : unstagedShown.length === 0 ? (
                    <p className="px-2 py-1 text-[0.65rem] opacity-50">{tr("quickOpenPalette.noMatchingFiles")}</p>
                  ) : undefined
                }
              />
            </Panel>
          );

          const stagedPanel = (
            <Panel
              key="staged"
              id="staged"
              data-workspace-scope="staged"
              role="region"
              aria-label={tr("stage.staged")}
              defaultSize={30}
              minSize={12}
              className="flex min-h-0 min-w-0 flex-col"
            >
              {sectionHeader(
                tr("stage.staged"),
                staged.length,
                <div className="flex items-center gap-1">
                  {typeof stagedSizeQuery.data === "number" && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-xs h-auto min-h-0 px-1 text-[0.65rem] opacity-70 hover:opacity-100"
                      title={tr("stagingView.showTheSizeRankingOfStaged")}
                      onClick={() => setSizeRankingOpen(true)}
                    >
                      {formatByteSize(stagedSizeQuery.data)}
                    </button>
                  )}
                  {staged.length > 0 && (
                    <button
                      type="button"
                      className="btn btn-xs btn-ghost"
                      disabled={busy}
                      onClick={() => unstageAllMutation.mutate()}
                    >
                      {tr("stage.unstageAll")}
                    </button>
                  )}
                  {/* フォルダの一括開閉。ツリー表示のときだけ意味があるので flat では出さない。 */}
                  {stagedListMode === "tree" && stagedShown.length > 0 && (
                    <TreeExpandButtons
                      label={tr("stage.staged")}
                      disabled={busy}
                      onCollapseAll={() => setAllDirsCollapsed("staged", stagedShown, true)}
                      onExpandAll={() => setAllDirsCollapsed("staged", stagedShown, false)}
                    />
                  )}
                  {!unstagedIsTop && expandButton}
                </div>,
              )}
              {(staged.length > 0 || stagedFilter || stagedExclude) &&
                sectionControls(
                  "staged",
                  stagedFilter,
                  setStagedFilter,
                  stagedExclude,
                  setStagedExclude,
                  true,
                )}
              <VirtualizedStagingRows
                rows={renderFileList("staged", stagedShown)}
                focusKey={focusedEntry?.kind === "staged" ? focusedEntry.key : null}
                empty={
                  staged.length === 0 ? (
                    <p className="px-2 py-1 text-[0.65rem] opacity-50">{tr("stagingView.noStagedChanges")}</p>
                  ) : stagedShown.length === 0 ? (
                    <p className="px-2 py-1 text-[0.65rem] opacity-50">{tr("quickOpenPalette.noMatchingFiles")}</p>
                  ) : undefined
                }
              />
            </Panel>
          );

          const [topPanel, bottomPanel] =
            stagingOrder === "stagedFirst"
              ? [stagedPanel, unstagedPanel]
              : [unstagedPanel, stagedPanel];

          return (
            <>
              {topPanel}
              <Separator className="h-1 shrink-0 bg-base-300 transition-colors hover:bg-primary" />
              {bottomPanel}
            </>
          );
        })()}

        <Separator className="h-1 shrink-0 bg-base-300 transition-colors hover:bg-primary" />

        <Panel
          id="commitBox"
          data-workspace-scope="commit-message"
          role="region"
          aria-label={tr("stagingView.commitMessage")}
          tabIndex={-1}
          defaultSize={30}
          minSize={12}
          className="flex min-h-0 min-w-0 flex-col border-t border-base-300"
        >
          <form
            className="flex min-h-0 flex-1 flex-col gap-1 p-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (message.trim().length === 0) return;
              commitMutation.mutate();
            }}
          >
            <textarea
              data-workspace-entry="preferred"
              className="textarea textarea-bordered textarea-xs field-radius-cap w-full min-h-0 flex-1 resize-none"
              placeholder={tr("stagingView.commitMessage")}
              value={message}
              onChange={(e) => {
                const next = e.target.value;
                setMessage(next);
                setCommitDraft(repoPath, next);
              }}
            />
            <div className="flex shrink-0 items-center justify-between">
              <label className="flex items-center gap-1.5 text-[0.65rem] opacity-80">
                <input
                  type="checkbox"
                  className="checkbox checkbox-xs"
                  checked={amend}
                  onChange={(e) => setAmend(e.target.checked)}
                />
                amend
              </label>
              <button
                type="submit"
                className="btn btn-xs btn-primary"
                disabled={commitMutation.isPending || message.trim().length === 0}
              >
                {commitMutation.isPending ? "Committing..." : "Commit"}
              </button>
            </div>
          </form>
        </Panel>
      </Group>

      {sizeRankingOpen && (
        <div className="modal modal-open" role="dialog" aria-modal="true" aria-label={tr("stagingView.stagedSizeList")}>
          <div className="modal-box flex h-[min(38rem,80vh)] w-[min(46rem,92vw)] max-w-none flex-col p-0">
            <div className="flex shrink-0 items-center justify-between border-b border-base-300 px-3 py-1.5 text-xs font-semibold">
              <span>{tr("stagingView.stagedFileSizes")}</span>
              <button
                type="button"
                className="btn btn-circle btn-xs btn-ghost"
                title={tr("errorDetailModal.closeEsc")}
                aria-label={tr("browseSpreadsheetView.close")}
                onClick={() => setSizeRankingOpen(false)}
              >
                ×
              </button>
            </div>
            <div className="shrink-0 border-b border-base-300 p-2">
              <input
                autoFocus
                className="input input-bordered input-sm w-full"
                placeholder={tr("stagingView.filterPaths")}
                value={sizeRankingFilter}
                onChange={(event) => setSizeRankingFilter(event.target.value)}
              />
            </div>
            <div className="min-h-0 flex-1 overflow-auto">
              {stagedFileSizesQuery.isLoading && <p className="p-3 text-xs opacity-60">{tr("rawFileEditorCard.loading")}</p>}
              {stagedFileSizesQuery.isError && <p className="p-3 text-xs text-error">{tr("stagingView.couldNotRetrieveSizeList")}</p>}
              {!stagedFileSizesQuery.isLoading && !stagedFileSizesQuery.isError && stagedFileSizes.length === 0 && (
                <p className="p-3 text-xs opacity-60">{tr("stagingView.noMatchingFiles")}</p>
              )}
              {stagedFileSizes.map((entry, index) => (
                <div key={entry.path} className="flex items-center gap-2 border-b border-base-300/60 px-3 py-1 text-xs" title={entry.path}>
                  <span className="w-6 shrink-0 text-right font-mono opacity-50">{index + 1}</span>
                  <span className="min-w-0 flex-1 truncate font-mono">{entry.path}</span>
                  <span className="shrink-0 font-mono opacity-75">{formatByteSize(entry.size)}</span>
                </div>
              ))}
            </div>
          </div>
          <div className="modal-backdrop" onClick={() => setSizeRankingOpen(false)} />
        </div>
      )}

      {pendingResolve && (
        <ConfirmDialog
          title={tr("stagingView.resolveAllConflicts")}
          message={tr("stagingView.filesWillBeProcessedUsingContinue", pendingResolve.paths.length, choiceLabel(
            pendingResolve.choice,
          ), pendingResolve.choice === "recreate" ? tr("stagingView.undo") : tr("stagingView.resolve"))}
          confirmLabel={pendingResolve.choice === "recreate" ? tr("stagingView.undo2") : tr("stagingView.resolve2")}
          danger={pendingResolve.choice === "recreate"}
          busy={conflictBusy}
          onConfirm={() => {
            const { choice, paths, scope } = pendingResolve;
            runConflict(choice, paths);
            if (scope === "selected") setCheckedConflicts(new Set());
            setPendingResolve(null);
          }}
          onCancel={() => setPendingResolve(null)}
        />
      )}
      {pendingDestructive && (
        <ConfirmDialog
          title={tr("stagingView.confirmDestructiveTitle")}
          message={tr(
            "stagingView.confirmDestructiveMessage",
            pendingDestructive.paths.length,
            pendingDestructive.action === "discard"
              ? tr("stagingView.discardAction")
              : tr("stagingView.deleteAction"),
            pendingDestructive.repoPath,
            pendingDestructive.paths.join("\n"),
          )}
          confirmLabel={
            pendingDestructive.action === "discard"
              ? tr("stagingView.confirmDiscard")
              : tr("stagingView.confirmDelete")
          }
          danger
          onConfirm={() => confirmDestructive(pendingDestructive)}
          onCancel={() => setPendingDestructive(null)}
        />
      )}
    </div>
  );
}

/**
 * 「戻せる操作」ポップオーバー。トリガー（戻せる操作 ▾）＋ 直下に絶対配置した小カード。
 * スタックは新しい順（reverse）で並べ、各行は説明文 + [戻す] ボタン。realIndex は
 * 非反転スタック上の位置（removeConflictResolutionAt に渡す）。open は親が持ち、
 * Ctrl+Z でも開けるようにしている。外側クリック / Esc で閉じ、開いたら先頭の
 * [戻す] にフォーカスする。
 */
function ConflictUndoMenu({
  stack,
  open,
  setOpen,
  undoing,
  onUndo,
}: {
  stack: ConflictUndoEntry[];
  open: boolean;
  setOpen: (open: boolean) => void;
  undoing: boolean;
  onUndo: (entry: ConflictUndoEntry, realIndex: number) => void;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  // パネルは position:fixed で描く（Conflicted セクションや外側コンテナの
  // overflow-hidden に切られないように）。トリガーの矩形から座標を計算する。
  const [pos, setPos] = useState<{ top: number; right: number } | null>(null);

  useEffect(() => {
    if (!open) {
      setPos(null);
      return;
    }
    const place = () => {
      const r = triggerRef.current?.getBoundingClientRect();
      if (r) setPos({ top: r.bottom + 4, right: window.innerWidth - r.right });
    };
    place();
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      // トリガー側（rootRef）か、portal したパネル（panelRef）の中なら閉じない。
      if (rootRef.current?.contains(target)) return;
      if (panelRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    window.addEventListener("resize", place);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", place);
    };
  }, [open, setOpen]);

  // パネルが実際に表示されたら（座標確定後）先頭の [戻す] にフォーカス。Ctrl+Z 経由でも
  // キーボードで辿れるようにする。resize での座標更新では再フォーカスしない（shown 不変）。
  const shown = open && pos !== null;
  useEffect(() => {
    if (shown) panelRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
  }, [shown]);

  // 新しいものが上。realIndex は非反転スタック上の位置を保持する。
  const rows = stack.map((entry, i) => ({ entry, realIndex: i })).reverse();

  return (
    <div ref={rootRef} className="inline-block normal-case">
      <button
        ref={triggerRef}
        type="button"
        className="btn btn-xs btn-ghost normal-case"
        title={tr("stagingView.chooseAResolvedActionToUndo")}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {tr("stagingView.undoableActions")}
      </button>
      {/* パネルは document.body へ portal する。トリガーはセクションヘッダの opacity-80
          配下にあり、CSS opacity は position:fixed の子孫にも伝播して半透明化してしまう
          （中身が透けて読みづらい）。portal で opacity 祖先から切り離し、不透明にする。 */}
      {open && pos && createPortal(
        <div
          ref={panelRef}
          className="fixed z-[120] max-h-64 w-64 overflow-y-auto rounded-md border border-base-300 bg-base-100 p-1 text-left shadow-xl"
          style={{ top: pos.top, right: pos.right }}
        >
          {rows.length === 0 ? (
            <p className="px-2 py-1 text-[0.65rem] opacity-60">{tr("stagingView.nothingToUndo")}</p>
          ) : (
            rows.map(({ entry, realIndex }) => (
              <div
                key={realIndex}
                className="flex items-center gap-1 rounded px-1 py-0.5 hover:bg-base-300/60"
              >
                <span
                  className="min-w-0 flex-1 truncate text-[0.7rem]"
                  title={entry.description}
                >
                  {entry.description}
                </span>
                <button
                  type="button"
                  className="btn btn-xs btn-ghost shrink-0 normal-case"
                  disabled={undoing}
                  onClick={() => onUndo(entry, realIndex)}
                >
                  {tr("stagingView.undo3")}
                </button>
              </div>
            ))
          )}
        </div>,
        document.body,
      )}
    </div>
  );
}
