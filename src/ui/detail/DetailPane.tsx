import { tr } from "../../lib/i18n";
import { useEffect } from "react";
import { Group, Panel, Separator, useDefaultLayout } from "react-resizable-panels";

import { useAppStore } from "../../store/app";
import { useActiveDiffTarget } from "../diff/useActiveDiffTarget";
import { useLogQuery } from "../hooks/queries";
import { LAYOUT_ID_DETAIL } from "../common/layout";
import { StagingView } from "./StagingView";
import { CommitFilesView } from "./CommitFilesView";
import { MonacoDiffView } from "./MonacoDiffView";

// パネルサイズを localStorage に永続化するためのストレージ（App.tsx と同じパターン）。
const layoutStorage = typeof localStorage !== "undefined" ? localStorage : undefined;

/**
 * 下段: 選択に追従する detail ペイン。
 * - WIP 選択 → 左に staging（Unstaged/Staged/conflicted + commit box）。
 * - commit 選択 → 左にそのコミットの変更ファイル。
 * 右は共通の Monaco diff。左右は水平方向にドラッグでリサイズ可能（幅は localStorage に永続化）。
 *
 * 高さ/幅伝播: 親の "detail" Panel（App.tsx）が `flex min-h-0 min-w-0 flex-col` で実ピクセル
 * サイズを持つので、ここで返す Group にも `min-h-0 flex-1` を付けて実サイズを継承する。
 * 各子 Panel は `flex min-h-0 min-w-0 flex-col` にして、StagingView / CommitFilesView /
 * MonacoDiffView 側の `flex-1 min-h-0` 連鎖で埋める（% ベースの h-full は使わない）。
 */
export function DetailPane() {
  const repoPath = useAppStore((s) => s.repoPath);
  const selectedFilePath = useAppStore((s) => s.selectedFilePath);
  const selectedFileSource = useAppStore((s) => s.selectedFileSource);
  const selectFile = useAppStore((s) => s.selectFile);

  const { target, isWip, selectedCommitId, commitFilesQuery } = useActiveDiffTarget();
  // useLogQuery は queryKey が同一なら react-query がキャッシュを共有するので、
  // useActiveDiffTarget 内部での呼び出しと合わせても追加のネットワークは発生しない。
  const logQuery = useLogQuery();
  const selectedCommit = logQuery.data?.find((c) => c.id === selectedCommitId);

  const detailLayout = useDefaultLayout({
    id: LAYOUT_ID_DETAIL,
    panelIds: ["files", "diff"],
    storage: layoutStorage,
  });

  // コミットを選んだ直後、まだファイル未選択なら先頭ファイルを既定表示。
  useEffect(() => {
    if (!selectedCommitId) return;
    const already =
      selectedFileSource?.kind === "commit" &&
      selectedFileSource.commitId === selectedCommitId &&
      selectedFilePath;
    if (already) return;
    const first = commitFilesQuery.data?.[0];
    if (first) selectFile(first.newPath, { kind: "commit", commitId: selectedCommitId });
  }, [selectedCommitId, commitFilesQuery.data, selectedFileSource, selectedFilePath, selectFile]);

  if (!repoPath) {
    return (
      <div className="flex flex-1 items-center justify-center text-sm opacity-60">
        {tr("detailPane.noRepositoryOpen")}
      </div>
    );
  }

  return (
    <Group
      orientation="horizontal"
      defaultLayout={detailLayout.defaultLayout}
      onLayoutChanged={detailLayout.onLayoutChanged}
      className="min-h-0 min-w-0 flex-1"
    >
      <Panel
        id="files"
        defaultSize={28}
        minSize="60px"
        className="flex min-h-0 min-w-0 flex-col border-r border-base-300"
      >
        {isWip ? (
          <StagingView />
        ) : selectedCommitId ? (
          <CommitFilesView
            commitId={selectedCommitId}
            commit={selectedCommit}
            files={commitFilesQuery.data}
            isLoading={commitFilesQuery.isLoading}
          />
        ) : null}
      </Panel>

      <Separator className="w-1 shrink-0 bg-base-300 transition-colors hover:bg-primary" />

      <Panel id="diff" data-workspace-scope="preview" role="region" aria-label={tr("detailPane.diffPreview")} tabIndex={-1} defaultSize={72} minSize="60px" className="flex min-h-0 min-w-0 flex-col">
        <MonacoDiffView target={target} />
      </Panel>
    </Group>
  );
}
