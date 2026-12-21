import { tr } from "./i18n";
import type { GitAction, GitError, GitErrorKind } from "../domain/errors";

type Key = Parameters<typeof tr>[0];

function text(key: Key, ...args: unknown[]): string {
  return tr(key, ...args);
}

const kindKeys: Partial<Record<GitErrorKind, Key>> = {
  indexLockExists: "gitError.indexLockExists",
  notARepository: "gitError.notARepository",
  branchNotFullyMerged: "gitError.branchNotFullyMerged",
  mergeInProgress: "gitError.mergeInProgress",
  mergeConflict: "gitError.mergeConflict",
  authRequired: "gitError.authRequired",
  nothingToCommit: "gitError.nothingToCommit",
  detachedHead: "gitError.detachedHead",
  networkError: "gitError.networkError",
};

const exactMessageKeys: Record<string, Key> = {
  "作業ツリーの変更と競合するため、スタッシュを適用できません。先に変更をコミット/退避してください。": "gitError.stashApplyConflict",
  "未コミットの変更があるため、ブランチを切り替えられません。": "gitError.uncommittedSwitch",
  "作業ツリーの変更と競合するため、この操作を完了できませんでした。": "gitError.worktreeConflict",
  "外部 diff ドライバの設定（git config diff.*.command）が壊れています。git-xl 等の削除残骸かもしれません。`git config --unset` で該当設定を外すと直ります。": "gitError.brokenDiffDriver",
  "このリポジトリにはまだ1つもコミットが無いため、スタッシュできません（stash は HEAD を基準に退避するため）。先に最初のコミットを作ってください。": "gitError.stashNeedsInitialCommit",
  "detached HEAD 状態です。": "gitError.detachedHead",
  "Windows の上限を超える長さのコマンドラインまたはパスを Git に渡しました。git の未インストールではありません。［対象パスを表示］から、Gitへ渡したパスを全件確認できます。": "gitError.pathCommandLineTooLong",
  "Windows の上限を超える長さのパスを処理できませんでした。git の未インストールではありません。詳細にOSエラーを表示します。": "gitError.pathTooLong",
  "Git が見つかりません。Git for Windows をインストールし、アプリを再起動してください。": "gitError.gitMissing",
  "git コマンドを実行できませんでした。git がインストールされているか確認してください。": "gitError.gitCommandFailed",
  "ファイルまたはフォルダを読み込めませんでした。": "gitError.readFileOrFolderFailed",
  "操作をキャンセルしました。": "gitError.operationCanceled",
  "Excelファイルが安全上限を超えているため開けません。": "gitError.excelTooLarge",
  "ファイルサイズを取得できませんでした。": "gitError.fileSizeFailed",
  "リポジトリ内の PSD ファイルを指定してください。": "gitError.psdRepoPathRequired",
  "ファイルが安全上限を超えているため開けません。": "gitError.fileTooLarge",
  "一時ワークツリー用フォルダを作成できませんでした。": "gitError.worktreeFolderCreateFailed",
  "一時ワークツリーのパスを決定できませんでした。": "gitError.worktreePathFailed",
  "フォルダを作成できませんでした。": "gitError.folderCreateFailed",
  "ロックファイルを削除できませんでした。": "gitError.lockFileDeleteFailed",
  "作成先には、新しく作成するフォルダのフルパスを指定してください。": "gitError.worktreePathRequired",
  "指定した worktree が見つかりません。": "gitError.worktreeNotFound",
  "現在開いている worktree は削除できません。別の worktree を開いてから実行してください。": "gitError.currentWorktreeDelete",
  "メインの bare worktree は削除できません。": "gitError.bareWorktreeDelete",
  "ファイルを保存できませんでした（フォルダを作成できません）。": "gitError.saveFileFolderFailed",
  "ファイルを保存できませんでした。": "gitError.saveFileFailed",
  "システム設定は管理者権限が必要です（書き込めませんでした）。": "gitError.systemConfigPermission",
  "ssh-keyscan を実行できませんでした。ssh がインストールされているか確認してください。": "gitError.sshKeyscanFailed",
  "ホストの鍵情報を取得できませんでした。ホスト名を確認してください。": "gitError.hostKeyFetchFailed",
  "ホームディレクトリを特定できませんでした。": "gitError.homeDirFailed",
  ".ssh フォルダを作成できませんでした。": "gitError.sshFolderCreateFailed",
  "known_hosts に書き込めませんでした。": "gitError.knownHostsWriteFailed",
  "鍵の種類は ed25519 か rsa を指定してください。": "gitError.sshKeyTypeInvalid",
  "鍵の名前が不正です。": "gitError.sshKeyNameInvalid",
  "同名の鍵が既に存在します。": "gitError.sshKeyExists",
  "ssh-keygen を実行できませんでした。ssh がインストールされているか確認してください。": "gitError.sshKeygenFailed",
  "~/.ssh/config を読み込めませんでした。": "gitError.sshConfigReadFailed",
  "~/.ssh/config に書き込めませんでした。": "gitError.sshConfigWriteFailed",
  "~/.ssh/known_hosts を読み込めませんでした。": "gitError.knownHostsReadFailed",
  "処理をキャンセルしました。": "gitError.processingCanceled",
};

const actionKeys: Record<string, Key> = {
  installGit: "gitError.action.installGit",
  removeIndexLock: "gitError.action.removeIndexLock",
  stashAndSwitch: "gitError.action.stashAndSwitch",
  keepAndSwitch: "gitError.action.keepAndSwitch",
  discardAndSwitch: "gitError.action.discardAndSwitch",
};

function localizeMessage(error: GitError): string {
  if (error.kind === "hostKeyUnknown") {
    const host = error.message.match(/ホスト ['「]([^'」]+)['」]/)?.[1];
    return host ? text("gitError.hostKeyUnknown", host) : text("gitError.hostKeyUnknownGeneric");
  }

  if (error.kind === "noUpstream") {
    const branch = error.message.match(/^(.+?) には追跡先/)?.[1];
    const command = error.message.match(/`([^`]+)`/)?.[1];
    return branch && command
      ? text("gitError.noUpstream", branch, command)
      : text("gitError.noUpstreamGeneric");
  }

  const kindKey = kindKeys[error.kind];
  if (kindKey) return text(kindKey);

  const exactKey = exactMessageKeys[error.message];
  if (exactKey) return text(exactKey);

  let match = error.message.match(/^PSD プレビューのファイルサイズ上限は (\d+) MiB です。$/);
  if (match) return text("gitError.psdPreviewTooLarge", match[1]);
  match = error.message.match(/^ブランチ '([^']+)' に upstream（追跡ブランチ）が設定されていません。$/);
  if (match) return text("gitError.branchNoUpstream", match[1]);
  match = error.message.match(/^リモートブランチ名を解釈できません: '([^']+)'$/);
  if (match) return text("gitError.remoteBranchParseFailed", match[1]);
  match = error.message.match(/^不明な reset モードです: (.+)$/);
  if (match) return text("gitError.unknownResetMode", match[1]);
  match = error.message.match(/^(.+) 設定ファイルの場所を特定できませんでした。$/);
  if (match) return text("gitError.configPathFailed", match[1]);
  match = error.message.match(/^(.+) 設定ファイルに書き込めませんでした。$/);
  if (match) return text("gitError.configWriteFailed", match[1]);

  // Unknown messages may contain paths, stderr fragments, or user data. Keep
  // them byte-for-byte intact rather than guessing at a translation.
  return error.message;
}

function localizeAction(action: GitAction): GitAction {
  const key = actionKeys[action.id] ?? (action.id.startsWith("addKnownHost") ? "gitError.action.addKnownHost" : undefined);
  return key ? { ...action, label: text(key) } : action;
}

/** Translate only known backend messages and labels; raw stderr is untouched. */
export function localizeGitError(error: GitError): GitError {
  return {
    ...error,
    message: localizeMessage(error),
    actions: error.actions?.map(localizeAction),
  };
}
