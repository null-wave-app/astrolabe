import { tr } from "../../lib/i18n";
import { useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Group, Panel, Separator, useDefaultLayout } from "react-resizable-panels";

import type { FileDiff } from "../../domain/diff";
import type { Commit } from "../../domain/types";
import { workspace } from "../../services";
import { copyText } from "../../lib/clipboard";
import { joinPath } from "../../lib/path";
import { useAppStore } from "../../store/app";
import { FileStatusIcon } from "../common/FileStatusIcon";
import { useContextMenu, type ContextMenuItem } from "../common/ContextMenu";
import { LAYOUT_ID_COMMIT_DETAIL } from "../common/layout";
import { focusWorkspaceScope } from "../hooks/useWorkspaceFocus";
import { useGitErrorHandler } from "../hooks/useGitError";
import { invalidateRepoQueries } from "../hooks/queries";
import { CommitInfoPanel } from "./CommitInfoPanel";

// パネルサイズを localStorage に永続化するためのストレージ（App.tsx と同じパターン）。
const layoutStorage = typeof localStorage !== "undefined" ? localStorage : undefined;

interface FilesSelection {
  paths: Set<string>;
  /** shift 範囲選択の起点。 */
  anchor: string | null;
}

const EMPTY_SELECTION: FilesSelection = { paths: new Set(), anchor: null };

/**
 * commit 選択時の detail 左カラム。上に「コミット情報」（SourceTree/GitKraken 風、
 * 右クリックで表示項目トグル可）、下にそのコミットの変更ファイル一覧（密な行）。
 *
 * 上下の境界は縦方向の resizable split（`Group orientation="vertical"`）にしてある。
 * 長いコミットメッセージで情報パネルが伸びてファイル一覧を押し出してしまう問題を防ぐため、
 * CommitInfoPanel 側は自分の割当パネル内で `overflow-y-auto` してスクロールする
 * （`flex min-h-0 flex-col` 連鎖。h-full は使わない）。ユーザーはドラッグでも調整できる。
 * サイズは `gitgui.layout.commitDetail.v1` として永続化。
 *
 * commit がまだ未確定（log 未ロード等）の間は info パネル自体を描画しない。
 * `useDefaultLayout` には `panelIds` を渡してあり、これは条件付きレンダリングされる
 * Panel を想定したライブラリ側の仕組み（layout.ts 内の他の Group と同じパターン）。
 */
export function CommitFilesView({
  commitId,
  commit,
  files,
  isLoading,
}: {
  commitId: string;
  /** 選択中コミットの完全なメタデータ。log 取得前などで見つからない間は undefined。 */
  commit: Commit | undefined;
  files: FileDiff[] | undefined;
  isLoading: boolean;
}) {
  const selectFile = useAppStore((s) => s.selectFile);
  const selectedFilePath = useAppStore((s) => s.selectedFilePath);
  const repoPath = useAppStore((s) => s.repoPath);
  const openFileHistory = useAppStore((s) => s.openFileHistory);

  const layout = useDefaultLayout({
    id: LAYOUT_ID_COMMIT_DETAIL,
    panelIds: ["info", "files"],
    storage: layoutStorage,
  });

  const menu = useContextMenu();
  const qc = useQueryClient();
  const onError = useGitErrorHandler();
  // このコミット時点の内容を作業ツリーへ復元（discard とは別物: HEAD/index には触れず、
  // `git restore --source=<commit> --worktree` で未ステージの変更として反映する）。
  // 複数選択時は選択されている全ファイルへバッチ適用する。
  const restoreSourceMutation = useMutation({
    mutationFn: (paths: string[]) => workspace.restoreSource(paths, commitId),
    onSuccess: () => invalidateRepoQueries(qc, repoPath),
    onError,
  });

  // StagingView と同じ複数選択パターン（plain=単一 / shift=範囲 / ctrl|cmd=トグル）。
  // 選択中のコミットが変わったら選択もクリアする。
  const [sel, setSel] = useState<FilesSelection>(EMPTY_SELECTION);
  useEffect(() => {
    setSel(EMPTY_SELECTION);
  }, [commitId]);

  const isSelected = (path: string) => sel.paths.has(path);

  const focusHistory = () => {
    const scope = document.querySelector<HTMLElement>('[data-workspace-scope="history"]');
    if (scope) focusWorkspaceScope(scope);
  };

  const focusFileEntry = (path: string) => {
    const entry = [...document.querySelectorAll<HTMLElement>('[data-workspace-scope="commit-files"] [data-workspace-entry]')]
      .find((element) => element.dataset.workspaceEntry === path);
    entry?.focus({ preventScroll: false });
  };

  const onFileListKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.nativeEvent.isComposing) return;
    if (document.querySelector(".modal.modal-open")) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest("input, textarea, select, [contenteditable=true], .monaco-editor")) return;

    if (event.key === "ArrowLeft") {
      event.preventDefault();
      event.stopPropagation();
      focusHistory();
      return;
    }
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    const list = files ?? [];
    if (list.length === 0) return;
    const current = selectedFilePath ? list.findIndex((file) => file.newPath === selectedFilePath) : -1;
    const from = current >= 0 ? current : event.key === "ArrowDown" ? -1 : list.length;
    const next = Math.max(0, Math.min(list.length - 1, from + (event.key === "ArrowDown" ? 1 : -1)));
    if (next === current) return;
    const path = list[next].newPath;
    event.preventDefault();
    event.stopPropagation();
    setSel({ paths: new Set([path]), anchor: path });
    selectFile(path, { kind: "commit", commitId });
    focusFileEntry(path);
  };

  /** クリック（修飾キーで複数選択）。diff プレビューは常にクリックしたファイルへ切り替える。 */
  const clickRow = (path: string, e: React.MouseEvent) => {
    const list = files ?? [];
    setSel((prev) => {
      if (e.shiftKey && prev.anchor) {
        const a = list.findIndex((f) => f.newPath === prev.anchor);
        const b = list.findIndex((f) => f.newPath === path);
        if (a >= 0 && b >= 0) {
          const [lo, hi] = a < b ? [a, b] : [b, a];
          return {
            paths: new Set(list.slice(lo, hi + 1).map((f) => f.newPath)),
            anchor: prev.anchor,
          };
        }
      }
      if (e.ctrlKey || e.metaKey) {
        const paths = new Set(prev.paths);
        if (paths.has(path)) paths.delete(path);
        else paths.add(path);
        return { paths, anchor: path };
      }
      return { paths: new Set([path]), anchor: path };
    });
    selectFile(path, { kind: "commit", commitId });
  };

  /** アクション対象のパス群: 行が現在の選択に含まれるなら選択全体、そうでなければ単一。 */
  const pathsFor = (path: string): string[] =>
    sel.paths.has(path) && sel.paths.size > 0 ? [...sel.paths] : [path];

  const fileList = (
    <div
      data-workspace-scope="commit-files"
      role="region"
      aria-label={tr("commitFilesView.changedFiles")}
      tabIndex={-1}
      onKeyDown={onFileListKeyDown}
      className="flex min-h-0 flex-1 flex-col"
    >
      <div className="border-b border-base-300 bg-base-200 px-2 py-0.5 text-[0.65rem] font-semibold uppercase tracking-wide opacity-80">
        {tr("commitFilesView.changedFiles")}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {isLoading && <p className="px-2 py-1 text-xs opacity-60">{tr("rawFileEditorCard.loading")}</p>}
        {menu.element}
        {files?.map((f) => {
          const active = isSelected(f.newPath);
          const batch = pathsFor(f.newPath);
          const n = batch.length > 1 ? tr("commitFilesView.items", batch.length) : "";
          const menuItems: ContextMenuItem[] = [
            // 上グループ: git 操作（復元 / 履歴）。
            {
              label: tr("commitFilesView.restoreFromThisCommitWorkingTree", n),
              onClick: () => restoreSourceMutation.mutate(batch),
            },
            ...(batch.length <= 1
              ? [
                  {
                    label: tr("browseExplorer.historyForThisFile"),
                    onClick: () => openFileHistory(f.newPath),
                  },
                ]
              : []),
            // 下グループ（その他・非 git）: パスのコピー（単一選択時）。
            ...(batch.length <= 1
              ? [
                  { label: "", separator: true },
                  { label: tr("browseExplorer.copyPath"), onClick: () => void copyText(f.newPath) },
                  ...(repoPath
                    ? [
                        {
                          label: tr("browseExplorer.copyFullPath"),
                          onClick: () => void copyText(joinPath(repoPath, f.newPath)),
                        },
                      ]
                    : []),
                ]
              : []),
          ];
          return (
            <div
              key={f.newPath}
              className={`group flex items-center gap-1.5 py-px pr-2 pl-1.5 text-xs leading-5 ${
                active ? "row-selected font-medium" : "hover:bg-base-content/10"
              }`}
              role="button"
              tabIndex={0}
              data-workspace-entry={f.newPath}
              data-workspace-selected={selectedFilePath === f.newPath ? "" : undefined}
              title={f.oldPath && f.oldPath !== f.newPath ? `${f.oldPath} → ${f.newPath}` : f.newPath}
              onClick={(e) => clickRow(f.newPath, e)}
              onContextMenu={(e) => menu.open(e, menuItems)}
            >
              <FileStatusIcon status={f.status} />
              <span className="flex-1 truncate">
                {f.oldPath && f.oldPath !== f.newPath ? `${f.oldPath} → ${f.newPath}` : f.newPath}
              </span>
            </div>
          );
        })}
        {files?.length === 0 && (
          <p className="px-2 py-1 text-xs opacity-60">{tr("commitFilesView.noChangedFiles")}</p>
        )}
      </div>
    </div>
  );

  if (!commit) {
    // info パネルがまだ出せない間は、ファイル一覧だけを描画（Group 自体を作らない）。
    return <div className="flex min-h-0 flex-1 flex-col overflow-hidden">{fileList}</div>;
  }

  return (
    <Group
      orientation="vertical"
      defaultLayout={layout.defaultLayout}
      onLayoutChanged={layout.onLayoutChanged}
      className="min-h-0 min-w-0 flex-1"
    >
      <Panel id="info" defaultSize={40} minSize={10} className="flex min-h-0 min-w-0 flex-col">
        <CommitInfoPanel commit={commit} />
      </Panel>

      {/* ダブルクリックでデフォルト分割（40/60）に戻すのはライブラリの既定動作（dblclick は
          内部で addEventListener されるため、React 側で onDoubleClick を渡す必要はない）。 */}
      <Separator className="h-1 shrink-0 bg-base-300 transition-colors hover:bg-primary" />

      <Panel id="files" defaultSize={60} minSize={15} className="flex min-h-0 min-w-0 flex-col">
        {fileList}
      </Panel>
    </Group>
  );
}
