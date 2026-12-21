import { useQuery } from "@tanstack/react-query";

import { workspace } from "../../services";
import { useAppStore } from "../../store/app";

// FileHistoryModal 専用の query hook 置き場。
// queries.ts は他エージェントが並行編集中のため、query key もここでローカルに定義する
// （queries.ts の queryKeys 集約には合流させない。refQueries.ts と同じ方針）。

/** 1 ファイルの履歴として取得する最大コミット数。巨大リポジトリでも十分な深さ。 */
const FILE_HISTORY_LIMIT = 200;

export const fileHistoryQueryKeys = {
  fileHistory: (repoPath: string | null, path: string | null) =>
    ["fileHistory", repoPath, path] as const,
};

/**
 * 指定パスを触ったコミット履歴（`workspace.log({ path })`）。
 * FileHistoryModal 用。path が null の間は取得しない。
 */
export function useFileHistoryQuery(path: string | null) {
  const repoPath = useAppStore((s) => s.repoPath);
  return useQuery({
    queryKey: fileHistoryQueryKeys.fileHistory(repoPath, path),
    queryFn: () =>
      workspace.log({ skip: 0, limit: FILE_HISTORY_LIMIT, path: path as string, follow: true }),
    enabled: repoPath !== null && Boolean(path),
  });
}
