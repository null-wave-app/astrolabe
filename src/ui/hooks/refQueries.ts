import { useQuery } from "@tanstack/react-query";

import { workspace } from "../../services";
import { useAppStore } from "../../store/app";

// このファイルは Tags/Stashes 専用の query hooks 置き場。
// queries.ts は他エージェントが並行編集中のため、query key もここでローカルに定義する
// （queries.ts の queryKeys 集約には合流させない）。

export const refQueryKeys = {
  tags: (repoPath: string | null) => ["tags", repoPath] as const,
  stashes: (repoPath: string | null) => ["stashes", repoPath] as const,
  worktrees: (repoPath: string | null) => ["worktrees", repoPath] as const,
};

/** タグ一覧（サイドバー Tags セクション）。 */
export function useTagsQuery() {
  const repoPath = useAppStore((s) => s.repoPath);
  return useQuery({
    queryKey: refQueryKeys.tags(repoPath),
    queryFn: () => workspace.tags(),
    enabled: repoPath !== null,
  });
}

/** スタッシュ一覧（サイドバー Stashes セクション）。 */
export function useStashesQuery() {
  const repoPath = useAppStore((s) => s.repoPath);
  return useQuery({
    queryKey: refQueryKeys.stashes(repoPath),
    queryFn: () => workspace.stashes(),
    enabled: repoPath !== null,
  });
}

/** worktree 一覧（サイドバー Worktrees セクション）。 */
export function useWorktreesQuery() {
  const repoPath = useAppStore((s) => s.repoPath);
  return useQuery({
    queryKey: refQueryKeys.worktrees(repoPath),
    queryFn: () => workspace.listWorktrees(repoPath ?? ""),
    enabled: repoPath !== null,
  });
}
