import { tr } from "../../lib/i18n";
import { useEffect, useMemo, useRef, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { revealItemInDir } from "@tauri-apps/plugin-opener";

import type { DirEntry } from "../../domain/diff";
import { copyText } from "../../lib/clipboard";
import { joinPath } from "../../lib/path";
import { workspace } from "../../services";
import { useAppStore } from "../../store/app";
import { openWithMenuItems, registerOpenWithApp } from "../common/openWithActions";
import { useGitErrorHandler } from "../hooks/useGitError";
import { treeArrowAction } from "../common/treeArrowAction";
import { useContextMenu, type ContextMenuItem } from "../common/ContextMenu";
import { isExcludedPath, isIncludedPath, joinRelPath } from "./browsePaths";
import { isDirOpen } from "./browseTree";
import { browseQueryKey, gitBrowseFileSource, type BrowseFileSource } from "./browseFileSource";
import { useWorkspaceKind, useWorkspaceRoot } from "../../lib/workspaceKind";

const ROW_BASE = "flex w-full items-center gap-1 py-px pr-2 text-xs leading-5 text-left focus-visible:bg-primary/15 focus-visible:text-base-content focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary";
const INDENT = 12; // 1 階層あたりのインデント幅(px)

/** ファイル/フォルダ共通の、リポジトリ相対・絶対パスのコピー項目。 */
export function buildPathCopyMenuItems(
  relPath: string,
  repoPath: string | null,
  onCopy: (path: string) => void = (path) => void copyText(path),
): ContextMenuItem[] {
  if (!repoPath) return [];
  const joined = joinPath(repoPath, relPath);
  // Git-relative paths use '/', but the copied absolute path should be directly usable in
  // Windows dialogs and SSH config without a mixed-separator suffix.
  const absPath = repoPath.includes("\\") || /^[A-Za-z]:/.test(repoPath)
    ? joined.replace(/\//g, "\\")
    : joined;
  return [
    { label: tr("browseExplorer.copyPath"), description: relPath, onClick: () => onCopy(relPath) },
    { label: tr("browseExplorer.copyFullPath"), description: absPath, onClick: () => onCopy(absPath) },
  ];
}

/** 1 ディレクトリ分のエントリを遅延取得して DirNode/FileNode を並べる（root / 展開時に使う）。 */
function EntryList({
  relPath,
  depth,
  filteredPaths,
  fileSource,
}: {
  relPath: string;
  depth: number;
  filteredPaths?: ReadonlySet<string>;
  fileSource: BrowseFileSource;
}) {
  const repoPath = useWorkspaceRoot();
  const exclude = useAppStore((s) => s.browseExclude);
  const include = useAppStore((s) => s.browseInclude);
  const query = useQuery({
    queryKey: browseQueryKey(["browseListDir", repoPath, relPath], fileSource),
    queryFn: () => fileSource.listDir(relPath),
    enabled: Boolean(repoPath),
  });

  if (query.isLoading) {
    return (
      <div className="py-px pr-2 text-xs opacity-60" style={{ paddingLeft: depth * INDENT + 8 }}>
        {tr("app.loading")}
      </div>
    );
  }
  if (query.isError) {
    return (
      <div className="py-px pr-2 text-xs text-error" style={{ paddingLeft: depth * INDENT + 8 }}>
        {tr("browseExplorer.couldNotLoadFolder")}
      </div>
    );
  }
  const rawEntries = query.data ?? [];
  // 除外フィルタ（ヘッダの「除外」欄）。ディレクトリも対象にして丸ごと隠せるようにする。
  const entries = rawEntries.filter((entry) => {
    const path = joinRelPath(relPath, entry.name);
    if (isExcludedPath(path, exclude)) return false;
    // 子ディレクトリは遅延ロードなので、名前が包含条件に一致しなくても残す。
    // ここで隠すと、その配下にある一致ファイルへ辿れなくなる。
    if (entry.isDir) {
      return !filteredPaths || [...filteredPaths].some((file) => file.startsWith(`${path}/`));
    }
    return isIncludedPath(path, include) && (!filteredPaths || filteredPaths.has(path));
  });
  if (entries.length === 0) {
    return (
      <div className="py-px pr-2 text-xs opacity-50" style={{ paddingLeft: depth * INDENT + 8 }}>
        {rawEntries.length === 0 ? tr("browseExplorer.empty") : tr("browseExplorer.noFilesMatchTheFilter")}
      </div>
    );
  }

  return (
    <>
      {entries.map((entry) =>
        entry.isDir ? (
          <DirNode key={entry.name} entry={entry} parentPath={relPath} depth={depth} filteredPaths={filteredPaths} fileSource={fileSource} />
        ) : (
          <FileNode key={entry.name} entry={entry} parentPath={relPath} depth={depth} />
        ),
      )}
    </>
  );
}

/**
 * ディレクトリ行。開閉はローカル state ではなくストアの共有状態（browseTreeSelf / browseTreeCascade）
 * を browseTree.ts の isDirOpen で合成して判定する。これにより Alt+クリックの再帰トグルや
 * ツールバーの全展開/全折りたたみを 1 か所から駆動できる。
 *  - 通常クリック: そのフォルダ単体をトグル（従来どおり。子孫へは波及しない）。
 *  - Alt+クリック: そのフォルダ以下（自分＋全子孫）を一律にトグル。未読み込みの子孫も、
 *    展開時に描画されたその場で「開き」と判定され、そこで初めて遅延ロードが走る。
 * 展開時のみ子を遅延取得するのは従来と同じ。
 */
function DirNode({
  entry,
  parentPath,
  depth,
  filteredPaths,
  fileSource,
}: {
  entry: DirEntry;
  parentPath: string;
  depth: number;
  filteredPaths?: ReadonlySet<string>;
  fileSource: BrowseFileSource;
}) {
  const relPath = joinRelPath(parentPath, entry.name);
  const open = useAppStore((s) =>
    isDirOpen(relPath, { self: s.browseTreeSelf, cascade: s.browseTreeCascade }),
  );
  const toggleBrowseDir = useAppStore((s) => s.toggleBrowseDir);
  const toggleBrowseDirRecursive = useAppStore((s) => s.toggleBrowseDirRecursive);
  const repoPath = useWorkspaceRoot();
  const menu = useContextMenu();

  // フォルダ行の右クリック。Staging のフォルダ右クリックと同じ作法に揃える
  // （エクスプローラーで開く ＋ パスのコピー）。失敗は握り潰す（この行に
  // エラー UX 導線が無いのは FileNode と同じ）。
  const buildMenuItems = (): ContextMenuItem[] => {
    if (!repoPath) return [];
    const absPath = joinPath(repoPath, relPath);
    return [
      {
        label: tr("browseExplorer.openInFileExplorer"),
        children: [
          {
            // 親フォルダを開いて、このフォルダを選択した状態にする。
            label: tr("browseExplorer.parentFolderSelectThisItem"),
            onClick: () => void revealItemInDir(absPath).catch(() => {}),
          },
          {
            // フォルダ自体を開いて中身を見せる（OS 既定のハンドラ＝エクスプローラー）。
            label: tr("browseExplorer.insideFolder"),
            onClick: () => void workspace.openPathWith(absPath, null).catch(() => {}),
          },
        ],
      },
      { label: "", separator: true },
      ...buildPathCopyMenuItems(relPath, repoPath),
    ];
  };

  return (
    <>
      <button
        type="button"
        data-browse-node={relPath}
        data-browse-kind="dir"
        data-workspace-entry="folder"
        data-browse-parent={parentPath}
        aria-expanded={open}
        className={`${ROW_BASE} hover:bg-base-content/10 ${menu.isOpen ? "row-context-target" : ""}`}
        style={{ paddingLeft: depth * INDENT + 4 }}
        onClick={(e) => (e.altKey ? toggleBrowseDirRecursive(relPath) : toggleBrowseDir(relPath))}
        onContextMenu={(e) => {
          const items = buildMenuItems();
          if (items.length > 0) menu.open(e, items);
        }}
        title={tr("browseExplorer.altClickToExpandOrCollapse", relPath)}
      >
        <span className="inline-block w-3 shrink-0 text-center opacity-70">{open ? "▾" : "▸"}</span>
        <span className="shrink-0">📁</span>
        <span className="truncate">{entry.name}</span>
      </button>
      {menu.element}
      {open && <EntryList relPath={relPath} depth={depth + 1} filteredPaths={filteredPaths} fileSource={fileSource} />}
    </>
  );
}

/**
 * ファイル行。クリックで閲覧ビューアに読み込む。選択中は強調表示。
 * 右クリックで「このファイルの履歴」（グローバルな FileHistoryModal を開く既存機構を再利用）、
 * 「プログラムで開く」（既定アプリ + 登録済みアプリ + アプリを追加…）、「エクスプローラーで表示」を出す。
 * メニュー本体（menu.element）は position:fixed なので、ネスト不正を避けるため
 * この行の <button> の外（フラグメント）に置く。
 */
function FileNode({ entry, parentPath, depth }: { entry: DirEntry; parentPath: string; depth: number }) {
  const relPath = joinRelPath(parentPath, entry.name);
  const selected = useAppStore((s) => s.browseSelectedPath) === relPath;
  const selectBrowseFile = useAppStore((s) => s.selectBrowseFile);
  const openFileHistory = useAppStore((s) => s.openFileHistory);
  const repoPath = useWorkspaceRoot();
  const workspaceKind = useWorkspaceKind();
  const menu = useContextMenu();

  const onError = useGitErrorHandler();
  const openWith = (absPath: string, app: string | null) => {
    void workspace.openPathWith(absPath, app).catch(onError);
  };

  const addAppViaDialog = async (absPath: string) => {
    const selected = await registerOpenWithApp();
    if (selected) await workspace.openPathWith(absPath, selected);
  };

  const buildMenuItems = (): ContextMenuItem[] => {
    const items: ContextMenuItem[] = [
      // 既存の履歴機構を再利用（fileHistoryPath をセット → App.tsx の FileHistoryModal が開く）。
      ...(workspaceKind === "repo" ? [{ label: tr("browseExplorer.historyForThisFile"), onClick: () => openFileHistory(relPath) }] : []),
    ];
    // repoPath があるときだけ絶対パスを組み立てられる。「プログラムで開く」「エクスプローラーで表示」を出す。
    if (repoPath) {
      const absPath = joinPath(repoPath, relPath);
      items.push({
        label: tr("browseExplorer.openWithProgram"),
        onClick: () => openWith(absPath, null),
        children: openWithMenuItems(
          (app) => openWith(absPath, app),
          () => void addAppViaDialog(absPath).catch(onError),
        ),
      });
      // OS のエクスプローラーで実ファイルを表示（StagingView と同じ握り潰し）。
      items.push({
        label: tr("browseExplorer.showInFileExplorer"),
        onClick: () => void revealItemInDir(absPath).catch(() => {}),
      });
    }
    if (repoPath) {
      items.push({ label: "", separator: true }, ...buildPathCopyMenuItems(relPath, repoPath));
    }
    return items;
  };

  return (
    <>
      <button
        type="button"
        // 「開いているファイルを表示」（ヘッダのボタン）でスクロール先を特定するための印。
        data-browse-file={relPath}
        data-browse-node={relPath}
        data-browse-kind="file"
        data-workspace-entry={selected ? "preferred" : "file"}
        data-workspace-activate=""
        data-browse-parent={parentPath}
        className={`${ROW_BASE} ${
          selected ? "row-selected font-medium" : "hover:bg-base-content/10"
        } ${menu.isOpen ? "row-context-target" : ""}`}
        style={{ paddingLeft: depth * INDENT + 4 }}
        onClick={() => selectBrowseFile(relPath)}
        onDoubleClick={() => { if (repoPath) openWith(joinPath(repoPath, relPath), null); }}
        onContextMenu={(e) => menu.open(e, buildMenuItems())}
        title={relPath}
      >
        <span className="inline-block w-3 shrink-0" />
        <span className="shrink-0 opacity-70">📄</span>
        <span className="truncate">{entry.name}</span>
      </button>
      {menu.element}
    </>
  );
}

/**
 * 閲覧モードの左ペイン: 作業ツリーの Explorer 風ツリー。ルート直下から始め、ディレクトリを
 * クリックしたときにだけ `browse_list_dir` でその中身を 1 階層ずつ遅延取得する（大きな
 * リポジトリでも初回に全走査しない）。.git はバックエンドが除外済み。
 */
export function BrowseExplorer({
  gitOnly = false,
  fileSource = gitBrowseFileSource,
}: {
  gitOnly?: boolean;
  fileSource?: BrowseFileSource;
}) {
  const repoPath = useWorkspaceRoot();
  const include = useAppStore((s) => s.browseInclude);
  const exclude = useAppStore((s) => s.browseExclude);
  const revealRequest = useAppStore((s) => s.browseRevealRequest);
  const handledReveal = useRef(revealRequest);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const hasFilter = Boolean(include.trim() || exclude.trim());
  const scopeFiles = useQuery({
    queryKey: browseQueryKey(["browseScopeFiles", repoPath, gitOnly], fileSource),
    // 「すべて」はディレクトリ表示と同じ実ファイル集合を対象にする。
    // ここで listFiles() を使うと、検索・除外を入力した瞬間だけ Git 管理下に縮む。
    queryFn: () => (gitOnly ? fileSource.listFiles() : fileSource.browseListFiles()),
    enabled: Boolean(repoPath && (gitOnly || hasFilter)),
  });
  const filteredPaths = useMemo(() => {
    if (!scopeFiles.data || (!gitOnly && !hasFilter)) return undefined;
    return new Set(
      scopeFiles.data.filter(
        (path) => isIncludedPath(path, include) && !isExcludedPath(path, exclude),
      ),
    );
  }, [scopeFiles.data, gitOnly, hasFilter, include, exclude]);

  // 「開いているファイルを表示」要求。ストア側で祖先が展開済みになっているが、
  // ツリーは遅延ロードなので目的の行がすぐ DOM に無いことがある。数フレーム
  // 追いかけて、現れた時点でスクロールする（見つからなければ諦める）。
  useEffect(() => {
    if (revealRequest === handledReveal.current) return;
    handledReveal.current = revealRequest;
    const { browseSelectedPath: selectedPath } = useAppStore.getState();
    if (!selectedPath) return;
    let tries = 0;
    let raf = 0;
    const tick = () => {
      const current = useAppStore.getState();
      if (current.browseSelectedPath !== selectedPath) return;
      const el = scrollRef.current?.querySelector<HTMLElement>(
        `[data-browse-file="${cssEscape(selectedPath)}"]`,
      );
      if (el) {
        el.scrollIntoView({ block: "center" });
        return;
      }
      // 遅延ロードが終わるまで少し待つ（約 30 フレーム＝0.5 秒程度で打ち切り）。
      if (tries++ < 30) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [revealRequest]);

  if (!repoPath) {
    return (
      <div className="flex h-full items-center justify-center p-2 text-center text-xs opacity-60">
        {tr("browseExplorer.openAWorkspaceToDisplayFiles")}
      </div>
    );
  }

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(event.key)) return;
    const root = scrollRef.current;
    const active = document.activeElement as HTMLElement | null;
    const current = active?.closest<HTMLElement>("[data-browse-node]");
    if (!root || event.ctrlKey || event.metaKey || event.altKey) return;
    if (!current || !root.contains(current)) {
      if (event.target !== root || !["ArrowUp", "ArrowDown"].includes(event.key)) return;
      const first = root.querySelector<HTMLElement>('[data-browse-kind="file"]')
        ?? root.querySelector<HTMLElement>("[data-browse-node]");
      if (!first) return;
      event.preventDefault();
      first.focus();
      if (first.dataset.browseKind === "file") first.click();
      return;
    }
    const nodes = [...root.querySelectorAll<HTMLElement>("[data-browse-node]")];
    const index = nodes.indexOf(current);
    if (index < 0) return;

    if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      event.preventDefault();
      const next = nodes[index + (event.key === "ArrowUp" ? -1 : 1)];
      next?.focus();
      if (next?.dataset.browseKind === "file") next.click();
      return;
    }
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    const action = treeArrowAction(
      event.key, current.dataset.browseKind === "dir", current.getAttribute("aria-expanded") === "true",
    );
    if (action === null) return;
    event.preventDefault();
    if (action === "expand" || action === "collapse") {
      current.click();
    } else if (action === "child") {
      const child = nodes[index + 1];
      if (child?.dataset.browseParent === current.dataset.browseNode) {
        child.focus();
        if (child.dataset.browseKind === "file") child.click();
      }
    } else {
      const parent = current.dataset.browseParent;
      root.querySelector<HTMLElement>(`[data-browse-node="${cssEscape(parent ?? "")}"]`)?.focus();
    }

  };
  return (
    <div ref={scrollRef} data-workspace-scope="explorer" role="region" aria-label={tr("browseExplorer.fileTree")}
      tabIndex={-1} className="min-h-0 flex-1 overflow-auto py-1" onKeyDown={handleKeyDown}>
      <EntryList relPath="" depth={0} filteredPaths={filteredPaths} fileSource={fileSource} />
    </div>
  );
}

/**
 * 属性セレクタに入れる文字列をエスケープする。パスに引用符やバックスラッシュが
 * 含まれてもセレクタが壊れないようにする（CSS.escape は属性値には使えないので自前）。
 */
function cssEscape(value: string): string {
  return value.replace(/["\\]/g, (m) => `\\${m}`);
}
