import { useQuery, type UseQueryResult } from "@tanstack/react-query";

import { workspace } from "../../services";
import type { FileDiff } from "../../domain/diff";
import { useAppStore } from "../../store/app";
import { useHeadCommitQuery, useLogQuery } from "../hooks/queries";
import { DEFAULT_DIFF_OPTIONS, useDiffTarget, type DiffTarget } from "./diffTarget";

export interface ActiveDiffTarget {
  target: DiffTarget | null;
  /** commit 表示ではなく WIP(staging) 表示か。 */
  isWip: boolean;
  /** commit 選択時のコミット id（それ以外は null）。 */
  selectedCommitId: string | null;
  /** commit の変更ファイル一覧クエリ（WIP 時は無効）。 */
  commitFilesQuery: UseQueryResult<FileDiff[]>;
}

/**
 * 現在の選択（WIP / commit）と関連クエリから Monaco に渡す DiffTarget を解決する共有フック。
 * DetailPane と DiffModal の双方が使う。react-query が同一 key を dedupe するので、
 * 両所から呼んでもネットワークは一度だけ。
 */
export function useActiveDiffTarget(): ActiveDiffTarget {
  const repoPath = useAppStore((s) => s.repoPath);
  const graphSelection = useAppStore((s) => s.graphSelection);
  const centerView = useAppStore((s) => s.centerView);

  // コミット表示モードでは常に staging を出す（グラフが無い＝WIP に戻る手段がないため）。
  const isWip = centerView === "commit" || graphSelection.kind === "wip";
  const selectedCommitId =
    !isWip && graphSelection.kind === "commit" ? graphSelection.id : null;

  const logQuery = useLogQuery();
  const commits = logQuery.data ?? [];
  const headQuery = useHeadCommitQuery();

  const commitFilesQuery = useQuery({
    queryKey: ["diff", "commit", repoPath, selectedCommitId],
    queryFn: ({ signal }) =>
      workspace.diffFiles({
        source: { kind: "commit", id: selectedCommitId as string },
        options: DEFAULT_DIFF_OPTIONS,
      }, signal),
    enabled: Boolean(repoPath && selectedCommitId),
  });

  const target = useDiffTarget(commits, commitFilesQuery.data, headQuery.data);

  return { target, isWip, selectedCommitId, commitFilesQuery };
}
