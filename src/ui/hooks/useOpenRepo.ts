import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import { workspace } from "../../services";
import type { CloneOptions } from "../../services";
import type { RepoInfo } from "../../domain/types";
import { useAppStore } from "../../store/app";
import { getRecentRepos, pushRecentRepo } from "../../store/recentRepos";
import { useGitErrorHandler } from "./useGitError";
import { invalidateRepoQueries } from "./queries";

/**
 * open/clone/init はいずれも「成功したら新しいアクティブリポジトリが決まる」という
 * 同じ後処理（repoPath 更新 + recentRepos 更新 + クエリ invalidate）を踏むので共通化する。
 */
function useRepoOpenSuccess() {
  const setRepoPath = useAppStore((s) => s.setRepoPath);
  const [recentRepos, setRecentRepos] = useState<string[]>(() => getRecentRepos());
  const qc = useQueryClient();

  const onSuccess = (repoInfo: RepoInfo) => {
    setRepoPath(repoInfo.path);
    // バックエンドが正規化して返したパスを最近リストに積む。
    setRecentRepos(pushRecentRepo(repoInfo.path));
    invalidateRepoQueries(qc, repoInfo.path);
  };

  return { recentRepos, onSuccess };
}

/**
 * リポジトリを開く（＝現在アクティブなリポジトリを切り替える）共有フック。
 * バックエンドは single-active なので open_repo は現在のリポジトリを置き換える。
 * recentRepos（localStorage）も同時に更新し、成功後に関連クエリを invalidate する。
 */
export function useOpenRepo() {
  const { recentRepos, onSuccess } = useRepoOpenSuccess();
  const onError = useGitErrorHandler();

  const mutation = useMutation({
    mutationFn: (path: string) => workspace.openRepo(path),
    onSuccess,
    onError,
  });

  return {
    recentRepos,
    openRepo: (path: string) => mutation.mutate(path),
    openRepoAsync: mutation.mutateAsync,
    isOpening: mutation.isPending,
    error: mutation.error,
  };
}

/** git clone（§1）。完了後そのリポジトリを開く。 */
export function useCloneRepo() {
  const { onSuccess } = useRepoOpenSuccess();
  const onError = useGitErrorHandler();

  const mutation = useMutation({
    mutationFn: (opts: CloneOptions) => workspace.clone(opts),
    onSuccess,
    onError,
  });

  return {
    cloneRepo: (opts: CloneOptions) => mutation.mutate(opts),
    cloneRepoAsync: mutation.mutateAsync,
    isCloning: mutation.isPending,
    error: mutation.error,
  };
}

/** git init（§1）。指定フォルダを初期化して開く。フォルダ名の再入力はさせない。 */
export function useInitRepo() {
  const { onSuccess } = useRepoOpenSuccess();
  const onError = useGitErrorHandler();

  const mutation = useMutation({
    mutationFn: (path: string) => workspace.init(path),
    onSuccess,
    onError,
  });

  return {
    initRepo: (path: string) => mutation.mutate(path),
    initRepoAsync: mutation.mutateAsync,
    isInitializing: mutation.isPending,
    error: mutation.error,
  };
}
