import { invoke } from "@tauri-apps/api/core";

import type {
  Branch,
  BrokenDiffDriver,
  CommitId,
  Commit,
  CommandLogEntry,
  ConfigEntry,
  ConfigFile,
  ConfigScope,
  ConflictSides,
  EolEntry,
  FanoutResult,
  GrepQuery,
  GrepResult,
  MergePreview,
  Remote,
  RepoInfo,
  SshKey,
  Stash,
  Tag,
  WorkingStatus,
  WorktreeEntry,
} from "../domain/types";
import type {
  ContentRef,
  DiffSpec,
  DirEntry,
  FileContent,
  FileDiff,
  SpreadsheetModel,
} from "../domain/diff";

import type {
  CloneOptions,
  CommitInput,
  LogOptions,
  PullOptions,
  PushOptions,
  SwitchOptions,
  WorkspaceService,
} from "./WorkspaceService";

let readJobSequence = 0;

function invokeReadJob<T>(
  command: "diff" | "diff_files" | "grep" | "spreadsheet_model" | "spreadsheet_part",
  args: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<T> {
  const jobId = `${command}-${Date.now()}-${++readJobSequence}`;
  const operation = invoke<T>(command, { ...args, jobId });
  if (!signal) return operation;

  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      void invoke<void>("cancel_job", { jobId });
      reject(new DOMException("The operation was aborted", "AbortError"));
    };
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
    operation.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

// Tauri invoke を叩く WorkspaceService 実装。
// Rust 側コマンドは Result<T, GitError> を返す。エラー時は invoke が
// GitError（serde 経由でシリアライズされたオブジェクト）で reject するので、
// ここでは特別なハンドリングをせずそのまま伝播させる（呼び出し側で isGitError で判定）。

export class TauriWorkspaceService implements WorkspaceService {
  // ── リポジトリ ──
  openRepo(path: string): Promise<RepoInfo> {
    return invoke<RepoInfo>("open_repo", { path });
  }

  currentRepo(): Promise<RepoInfo | null> {
    return invoke<RepoInfo | null>("current_repo");
  }

  clone(opts: CloneOptions): Promise<RepoInfo> {
    return invoke<RepoInfo>("clone", { opts });
  }

  cancelClone(): Promise<void> {
    return invoke<void>("cancel_clone");
  }

  cancelJob(jobId: string): Promise<void> {
    return invoke<void>("cancel_job", { jobId });
  }

  init(path: string): Promise<RepoInfo> {
    return invoke<RepoInfo>("init", { path });
  }

  removeIndexLock(): Promise<void> {
    return invoke<void>("remove_index_lock");
  }

  // ── 履歴 / グラフ ──
  log(opts: LogOptions): Promise<Commit[]> {
    return invoke<Commit[]>("log", { opts });
  }

  listFiles(ref?: string): Promise<string[]> {
    return invoke<string[]>("list_files", { ref: ref ?? null });
  }

  browseListDir(relPath: string): Promise<DirEntry[]> {
    return invoke<DirEntry[]>("browse_list_dir", { relPath });
  }

  browseListFiles(): Promise<string[]> {
    return invoke<string[]>("browse_list_files");
  }

  // ── status ──
  status(repoPath?: string): Promise<WorkingStatus> {
    return invoke<WorkingStatus>("status", { repoPath });
  }

  // ── 差分 ──
  diff(spec: DiffSpec, signal?: AbortSignal): Promise<FileDiff[]> {
    return invokeReadJob<FileDiff[]>("diff", { spec }, signal);
  }

  diffFiles(spec: DiffSpec, signal?: AbortSignal): Promise<FileDiff[]> {
    return invokeReadJob<FileDiff[]>("diff_files", { spec }, signal);
  }
  remergeDiffPaths(commit: string): Promise<string[]> {
    return invoke<string[]>("remerge_diff_paths", { commit });
  }
  fileSize(path: string, ref: ContentRef): Promise<number> {
    return invoke<number>("file_size", { path, ref });
  }
  fileContent(path: string, ref: ContentRef): Promise<FileContent> {
    return invoke<FileContent>("file_content", { path, ref });
  }

  fileContentForceText(path: string, ref: ContentRef): Promise<FileContent> {
    return invoke<FileContent>("file_content_force_text", { path, ref });
  }

  grep(query: GrepQuery, signal?: AbortSignal): Promise<GrepResult> {
    return invokeReadJob<GrepResult>("grep", { query }, signal);
  }

  filePsdBytes(path: string, ref: ContentRef): Promise<ArrayBuffer> {
    return invoke<ArrayBuffer>("file_psd_bytes", { path, ref });
  }

  fileDataUrl(path: string, ref: ContentRef): Promise<string | null> {
    return invoke<string | null>("file_data_url", { path, ref });
  }

  spreadsheetModel(path: string, ref: ContentRef, signal?: AbortSignal): Promise<SpreadsheetModel> {
    return invokeReadJob<SpreadsheetModel>("spreadsheet_model", { path, ref }, signal);
  }

  spreadsheetPart(path: string, ref: ContentRef, partName: string, signal?: AbortSignal): Promise<string | null> {
    return invokeReadJob<string | null>("spreadsheet_part", { path, ref, partName }, signal);
  }

  mergeBase(a: string, b: string): Promise<CommitId | null> {
    return invoke<CommitId | null>("merge_base", { a, b });
  }

  unpushedCommits(): Promise<CommitId[]> {
    return invoke<CommitId[]>("unpushed_commits");
  }

  // ── ステージ / コミット ──
  stage(paths: string[]): Promise<void> {
    return invoke<void>("stage", { paths });
  }

  stageAll(): Promise<void> {
    return invoke<void>("stage_all");
  }

  stagedSize(): Promise<number> {
    return invoke<number>("staged_size");
  }

  stagedFileSizes(): Promise<import("../domain/types").StagedFileSize[]> {
    return invoke("staged_file_sizes");
  }

  unstage(paths: string[]): Promise<void> {
    return invoke<void>("unstage", { paths });
  }

  unstageAll(): Promise<void> {
    return invoke<void>("unstage_all");
  }

  discard(paths: string[]): Promise<void> {
    return invoke<void>("discard", { paths });
  }

  deleteUntracked(paths: string[]): Promise<void> {
    return invoke<void>("delete_untracked", { paths });
  }

  cleanAll(paths: string[]): Promise<void> {
    return invoke<void>("clean_all", { paths });
  }

  applyPatch(patch: string, opts: { cached: boolean; reverse: boolean }): Promise<void> {
    return invoke<void>("apply_patch", {
      patch,
      cached: opts.cached,
      reverse: opts.reverse,
    });
  }

  restoreSource(paths: string[], source: CommitId): Promise<void> {
    return invoke<void>("restore_source", { paths, source });
  }

  commit(input: CommitInput): Promise<CommitId> {
    return invoke<CommitId>("commit", { input });
  }

  resolveOurs(paths: string[]): Promise<void> {
    return invoke<void>("resolve_ours", { paths });
  }

  resolveTheirs(paths: string[]): Promise<void> {
    return invoke<void>("resolve_theirs", { paths });
  }

  recreateConflict(paths: string[]): Promise<void> {
    return invoke<void>("recreate_conflict", { paths });
  }

  conflictSides(): Promise<ConflictSides> {
    return invoke<ConflictSides>("conflict_sides");
  }

  // ── ブランチ / リモート ──
  branches(): Promise<Branch[]> {
    return invoke<Branch[]>("branches");
  }

  createBranch(name: string, from?: CommitId): Promise<void> {
    return invoke<void>("create_branch", { name, from });
  }

  renameBranch(oldName: string, newName: string): Promise<void> {
    return invoke<void>("rename_branch", { oldName, newName });
  }

  deleteBranch(name: string, force?: boolean, expectedRepoPath?: string): Promise<void> {
    return invoke<void>("delete_branch", {
      name,
      force: force ?? false,
      expectedRepoPath: expectedRepoPath ?? null,
    });
  }

  switchBranch(name: string, opts?: SwitchOptions): Promise<void> {
    // Tauri は Option でない引数キーの欠落を弾くため、未指定でも空オブジェクトを渡す。
    return invoke<void>("switch_branch", { name, opts: opts ?? {} });
  }

  fetch(remote?: string, userInitiated = false): Promise<void> {
    return invoke<void>("fetch", { remote, userInitiated });
  }

  pull(opts?: PullOptions, userInitiated = false): Promise<void> {
    return invoke<void>("pull", { opts: opts ?? {}, userInitiated });
  }

  push(opts?: PushOptions, userInitiated = false): Promise<void> {
    return invoke<void>("push", { opts: opts ?? {}, userInitiated });
  }

  merge(branch: string): Promise<void> {
    return invoke<void>("merge", { branch });
  }

  updateBranch(branch: string): Promise<void> {
    return invoke<void>("update_branch", { branch });
  }

  fetchRemoteToLocal(remoteBranch: string): Promise<void> {
    return invoke<void>("fetch_remote_to_local", { remoteBranch });
  }

  addWorktree(path: string, branch: string): Promise<void> {
    return invoke<void>("add_worktree", { path, branch });
  }

  createWorktree(path: string, branch: string): Promise<void> {
    return invoke<void>("create_worktree", { path, branch, userInitiated: true });
  }

  removeWorktree(path: string): Promise<void> {
    return invoke<void>("remove_worktree", { path });
  }

  // repoPath は query key 用の引数（single-active なのでバックエンドは現在のリポジトリを見る）。
  listWorktrees(_repoPath: string): Promise<WorktreeEntry[]> {
    return invoke<WorktreeEntry[]>("worktree_list");
  }

  // ── コミット操作 ──
  resetTo(commit: CommitId, mode: "soft" | "mixed" | "hard"): Promise<void> {
    return invoke<void>("reset_to", { commit, mode });
  }

  revertCommit(commit: CommitId): Promise<void> {
    return invoke<void>("revert_commit", { commit });
  }

  cherryPick(commit: CommitId): Promise<void> {
    return invoke<void>("cherry_pick", { commit });
  }

  checkoutCommit(commit: CommitId): Promise<void> {
    return invoke<void>("checkout_commit", { commit });
  }

  createTag(name: string, target?: CommitId): Promise<void> {
    return invoke<void>("create_tag", { name, target: target ?? null });
  }

  deleteTag(name: string): Promise<void> {
    return invoke<void>("delete_tag", { name });
  }

  // ── fan-out 逆マージ ──
  mergePreview(source: string, targets: string[]): Promise<MergePreview[]> {
    return invoke<MergePreview[]>("merge_preview", { source, targets });
  }

  fanoutMerge(source: string, targets: string[], push: boolean): Promise<FanoutResult[]> {
    return invoke<FanoutResult[]>("fanout_merge", { source, targets, push });
  }

  pushBranches(branches: string[]): Promise<import("../domain/types").BranchPushResult[]> {
    return invoke("push_branches", { branches });
  }

  // ── タグ / スタッシュ ──
  tags(): Promise<Tag[]> {
    return invoke<Tag[]>("tags");
  }

  stashes(): Promise<Stash[]> {
    return invoke<Stash[]>("stashes");
  }

  stashCreate(message?: string, includeUntracked?: boolean, paths?: string[]): Promise<void> {
    return invoke<void>("stash_create", {
      message: message ?? null,
      includeUntracked: includeUntracked ?? false,
      paths: paths && paths.length > 0 ? paths : null,
    });
  }

  stashApply(index: number): Promise<void> {
    return invoke<void>("stash_apply", { index });
  }

  stashPop(index: number): Promise<void> {
    return invoke<void>("stash_pop", { index });
  }

  stashDrop(index: number): Promise<void> {
    return invoke<void>("stash_drop", { index });
  }

  stashClear(): Promise<void> {
    return invoke<void>("stash_clear");
  }

  commitCount(refs?: string[]): Promise<number> {
    return invoke<number>("commit_count", { refs });
  }

  // ── ファイル編集 ──
  writeFile(path: string, content: string): Promise<void> {
    return invoke<void>("write_file", { path, content });
  }

  // ── リポジトリ設定：config / remote ──
  getConfig(key: string, opts?: { global?: boolean }): Promise<string | null> {
    return invoke<string | null>("get_config", { key, global: opts?.global ?? false });
  }

  setConfig(key: string, value: string, opts?: { global?: boolean }): Promise<void> {
    return invoke<void>("set_config", { key, value, global: opts?.global ?? false });
  }

  readConfigFile(scope: ConfigScope): Promise<ConfigFile> {
    return invoke<ConfigFile>("read_config_file", { scope });
  }

  writeConfigFile(scope: ConfigScope, content: string): Promise<void> {
    return invoke<void>("write_config_file", { scope, content });
  }

  configEntries(): Promise<ConfigEntry[]> {
    return invoke<ConfigEntry[]>("config_entries");
  }

  remotes(): Promise<Remote[]> {
    return invoke<Remote[]>("remotes");
  }

  addRemote(name: string, url: string): Promise<void> {
    return invoke<void>("add_remote", { name, url });
  }

  removeRemote(name: string): Promise<void> {
    return invoke<void>("remove_remote", { name });
  }

  setRemoteUrl(name: string, url: string): Promise<void> {
    return invoke<void>("set_remote_url", { name, url });
  }

  addKnownHost(host: string): Promise<void> {
    return invoke<void>("add_known_host", { host });
  }

  sshKeys(): Promise<SshKey[]> {
    return invoke<SshKey[]>("ssh_keys");
  }

  sshKeygen(opts: {
    name: string;
    type: "ed25519" | "rsa";
    comment?: string;
    passphrase?: string;
    bits?: number;
  }): Promise<void> {
    return invoke<void>("ssh_keygen", {
      name: opts.name,
      keyType: opts.type,
      comment: opts.comment ?? null,
      passphrase: opts.passphrase ?? null,
      bits: opts.bits ?? null,
    });
  }

  readSshConfig(): Promise<string> {
    return invoke<string>("read_ssh_config");
  }

  writeSshConfig(content: string): Promise<void> {
    return invoke<void>("write_ssh_config", { content });
  }

  knownHostsList(): Promise<string[]> {
    return invoke<string[]>("known_hosts_list");
  }

  brokenDiffDrivers(): Promise<BrokenDiffDriver[]> {
    return invoke<BrokenDiffDriver[]>("broken_diff_drivers");
  }

  // ── 改行コード ──
  eolInfo(paths?: string[]): Promise<EolEntry[]> {
    return invoke<EolEntry[]>("eol_info", { paths });
  }

  renormalize(paths?: string[]): Promise<void> {
    return invoke<void>("renormalize", { paths });
  }

  commandHistory(limit?: number): Promise<CommandLogEntry[]> {
    return invoke<CommandLogEntry[]>("command_history", { limit: limit ?? null });
  }

  mergeInProgress(): Promise<boolean> {
    return invoke<boolean>("merge_in_progress");
  }

  mergeAbort(): Promise<void> {
    return invoke<void>("merge_abort");
  }

  openPathWith(path: string, app: string | null): Promise<void> {
    return invoke<void>("open_path_with", { path, app });
  }

  probeUrl(url: string): Promise<boolean> {
    return invoke<boolean>("probe_url", { url });
  }
}
