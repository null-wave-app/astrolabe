import type {
  Branch,
  BrokenDiffDriver,
  Commit,
  CommitId,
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

// バックエンド（Rust → git 子プロセス）に対するフロントの契約。
// 実装は Tauri invoke を叩く TauriWorkspaceService（実装は SubAgent）。
// すべて非同期。失敗時は domain/errors.ts の GitError を throw する。

export interface LogOptions {
  /** ページング開始位置（コミット数） */
  skip: number;
  /** 取得件数 */
  limit: number;
  /** 表示 ref の絞り込み（設計メモ §3.2 横展開対策）。空 = 全部 */
  refs?: string[];
  /** メッセージ検索（§3） */
  grep?: string;
  /** author 絞り込み（§3） */
  author?: string;
  /** パス絞り込み（§3） */
  path?: string;
  /** 期間 since（git が解釈できる日付/相対表記。例 "2024-01-01" / "2 weeks ago"） */
  since?: string;
  /** 期間 until */
  until?: string;
  /** pickaxe 内容検索の語（空 = 無効） */
  pickaxe?: string;
  /** pickaxe モード：addRemove=-S（その語が登場/消滅したコミット）／modify=-G（書き換え含め触れた全コミット） */
  pickaxeMode?: "addRemove" | "modify";
  /** リネーム追従（git log --follow）。path が単一のときのみ有効 */
  follow?: boolean;
  /** 正規表現モード：grep を拡張正規表現(-E)扱いにし、pickaxe を --pickaxe-regex にする */
  regex?: boolean;
}

export interface CommitInput {
  message: string;
  /** 直前コミットを修正（§5 amend） */
  amend?: boolean;
  /** 署名する（§5） */
  sign?: boolean;
}

export interface SwitchOptions {
  /** 未保存変更の扱い。未指定で衝突したら GitError(uncommittedChangesBlockSwitch) を返す */
  onConflict?: "stash" | "keep" | "discard";
}

export interface PullOptions {
  rebase?: boolean;
  remote?: string;
}

export interface PushOptions {
  remote?: string;
  /** upstream 未設定時に設定 */
  setUpstream?: boolean;
  force?: boolean;
}

export interface CloneOptions {
  url: string;
  /** クローン先ディレクトリ（親フォルダ + リポジトリ名で完成したパス） */
  path: string;
  /** sparse checkout（§1） */
  sparse?: boolean;
  /** shallow clone の depth（§1） */
  depth?: number;
  /** サブモジュール再帰（§1） */
  recursive?: boolean;
}

export interface WorkspaceService {
  // ── リポジトリ ──
  openRepo(path: string): Promise<RepoInfo>;
  currentRepo(): Promise<RepoInfo | null>;
  /** clone（専用モーダル。§1。完了後そのリポジトリを開く） */
  clone(opts: CloneOptions): Promise<RepoInfo>;
  /** 実行中の `clone_with_progress`（ストリーミング clone）にキャンセルを要求する（§1）。
   *  実際の停止はバックエンドの読み取りループが行い、その後 `CloneEvent.Done{success:false}`
   *  が届く（キャンセルも失敗と同じ終わり方をする）。 */
  cancelClone(): Promise<void>;
  cancelJob(jobId: string): Promise<void>;
  /** git init（§1。指定フォルダを初期化して開く） */
  init(path: string): Promise<RepoInfo>;
  /** `.git/index.lock` を削除（§17 復旧アクション）。別プロセス異常終了で残ったロックの回収用。
   *  ⚠他の git プロセスが動いていないことを UI 側で確認してから呼ぶこと。 */
  removeIndexLock(): Promise<void>;

  // ── 履歴 / グラフ（設計メモ §3）──
  log(opts: LogOptions): Promise<Commit[]>;
  /** 追跡ファイルのパス一覧。ref 未指定なら作業ツリー（git ls-files）、指定時はその ref の
   *  ツリー（git ls-tree -r <ref>）。別ブランチ履歴の検索候補にそのブランチ限定パスを出すため */
  listFiles(ref?: string): Promise<string[]>;
  /** 閲覧モードの Explorer ツリー用に、作業ツリー上の 1 ディレクトリを遅延列挙する。
   *  relPath はリポジトリルートからの相対パス（"" でルート）。.git は除外し、ディレクトリ先・
   *  名前昇順で返す。".." を含むパスは拒否する（ルート外への脱出防止）。 */
  browseListDir(relPath: string): Promise<DirEntry[]>;
  /** Explorer の「すべて」モード用の全ファイル一覧。.git 以外は gitignore を含めて返す。 */
  browseListFiles(): Promise<string[]>;

  // ── status（§5, §14 ストリーミング要件は実装側で）──
  status(repoPath?: string): Promise<WorkingStatus>;

  // ── 差分（§4）──
  diff(spec: DiffSpec, signal?: AbortSignal): Promise<FileDiff[]>;
  diffFiles(spec: DiffSpec, signal?: AbortSignal): Promise<FileDiff[]>;
  /** マージコミットの再マージ差分に含まれるパス。非マージは空。 */
  remergeDiffPaths(commit: string): Promise<string[]>;
  /** 内容を読み込まず、指定refのファイルサイズをバイト単位で返す。 */
  fileSize(path: string, ref: ContentRef): Promise<number>;
  /** Monaco surface 用のファイル全文 */
  fileContent(path: string, ref: ContentRef): Promise<FileContent>;
  /**
   * バイナリ判定/サイズ上限で `fileContent` が中身を省略したファイルを、それでも
   * テキストとして読む。ユーザーが「それでも開く」を選んだときだけ呼ぶ。
   * 10MB 超のファイルは omitted=true のまま返り、開けない。
   */
  fileContentForceText(path: string, ref: ContentRef): Promise<FileContent>;
  /**
   * リポジトリ全体のファイル内容検索（Ctrl+Shift+F）。`git grep` ベース。
   * ヒット 0 件はエラーではなく空の matches。上限到達時は truncated=true。
   */
  grep(query: GrepQuery, signal?: AbortSignal): Promise<GrepResult>;
  /** PSDプレビュー用のバイナリ取得（作業ツリーまたはGitの指定版）。 */
  filePsdBytes(path: string, ref: ContentRef): Promise<ArrayBuffer>;
  /** 画像/動画プレビュー用：指定 ref のファイルを data URL（data:<mime>;base64,...）で返す。
   *  拡張子から mime 判定。存在しない/大きすぎる場合は null（§4 バイナリプレビュー） */
  fileDataUrl(path: string, ref: ContentRef): Promise<string | null>;
  /** .xlsx/.xlsm を正規化モデルにパースして返す（Excel 差分ビューア）。差分算出はフロント側で
   *  original/modified 両 ref のモデルを突き合わせて行う。OOXML でなければ unsupported=true。 */
  spreadsheetModel(path: string, ref: ContentRef, signal?: AbortSignal): Promise<SpreadsheetModel>;
  /** スプレッドシート内の1パーツ（xl/media の画像等）を base64 data URL で遅延取得（P2）。
   *  partName は MediaEntry.name / DrawingAnchor.mediaName。無い/大きすぎ/MIME 不明なら null。 */
  spreadsheetPart(path: string, ref: ContentRef, partName: string, signal?: AbortSignal): Promise<string | null>;
  /** 2 ブランチ/コミットの共通祖先（git merge-base）。無関係な履歴なら null。
   *  ブランチ差分ビューアーの「分岐点」基準の全文取得に使う */
  mergeBase(a: string, b: string): Promise<CommitId | null>;
  /** ローカルブランチにあってどのリモート追跡refからも到達できないコミット（未push）。グラフの色分け用 */
  unpushedCommits(): Promise<CommitId[]>;

  // ── ステージ / コミット（§5）──
  stage(paths: string[]): Promise<void>;
  stageAll(): Promise<void>;
  /** index上の、今回ステージ済みファイル内容の合計バイト数（削除は0）。 */
  stagedSize(): Promise<number>;
  stagedFileSizes(): Promise<import("../domain/types").StagedFileSize[]>;
  unstage(paths: string[]): Promise<void>;
  unstageAll(): Promise<void>;
  /** 破棄(reset): tracked の変更を HEAD/index に戻す（git restore）。untracked には触れない */
  discard(paths: string[]): Promise<void>;
  /** 削除(del): untracked ファイルを削除（git clean -f）*/
  deleteUntracked(paths: string[]): Promise<void>;
  /** Clean: 破棄 + 削除をまとめて（reset --hard 相当）。⚠️復元不可なので UI で強い確認を出す */
  cleanAll(paths: string[]): Promise<void>;
  /** hunk 単位ステージ等の低レベル操作：unified diff patch を git apply で適用。
   *  cached=true で index に適用（=ステージ）、reverse=true で取り消し方向。 */
  applyPatch(patch: string, opts: { cached: boolean; reverse: boolean }): Promise<void>;
  /** 指定コミット時点のファイル内容を作業ツリー(Unstaged)へ復元：
   *  `git restore --source=<source> --worktree -- <paths>`。discard(HEAD/index へ戻す)とは別。 */
  restoreSource(paths: string[], source: CommitId): Promise<void>;
  commit(input: CommitInput): Promise<CommitId>;

  // ── コンフリクト解決（§7）──
  /** 競合ファイルを ours（現在のブランチ側）で解決：git checkout --ours -- <paths> ＋ git add */
  resolveOurs(paths: string[]): Promise<void>;
  /** 競合ファイルを theirs（取り込む側）で解決：git checkout --theirs -- <paths> ＋ git add */
  resolveTheirs(paths: string[]): Promise<void>;
  /** 解決を取り消して競合状態（マーカー）を再生成：git checkout -m -- <paths>。
   *  ⚠マージ未コミットのときのみ有効（コミット後は reset が必要）。 */
  recreateConflict(paths: string[]): Promise<void>;
  /** 進行中マージの ours/theirs の名前（ボタン/ヘッダを実ブランチ名で出すため） */
  conflictSides(): Promise<ConflictSides>;

  // ── ブランチ / リモート（§6）──
  branches(): Promise<Branch[]>;
  createBranch(name: string, from?: CommitId): Promise<void>;
  switchBranch(name: string, opts?: SwitchOptions): Promise<void>;
  /** ブランチ名を変更（git branch -m <old> <new>） */
  renameBranch(oldName: string, newName: string): Promise<void>;
  /** ブランチを削除（git branch -d、force=true で -D。未マージでも強制削除） */
  /** `expectedRepoPath` を渡すと、実行時のアクティブリポジトリと一致する場合だけ削除する。 */
  deleteBranch(name: string, force?: boolean, expectedRepoPath?: string): Promise<void>;
  fetch(remote?: string, userInitiated?: boolean): Promise<void>;
  pull(opts?: PullOptions, userInitiated?: boolean): Promise<void>;
  push(opts?: PushOptions, userInitiated?: boolean): Promise<void>;
  /** 右クリックしたブランチを現在のブランチにマージ（git merge <branch>） */
  merge(branch: string): Promise<void>;
  /** ブランチを upstream の最新に FF 更新（checkout せず）: git fetch <remote> <branch>:<branch> */
  updateBranch(branch: string): Promise<void>;
  /** リモート追跡ブランチ（"origin/foo"）を対応するローカルブランチへ FF-only で取り込む
   *  （checkout しない = Switch しない。ローカルが無ければ作成）。「複数のブランチを最新にする」用。 */
  fetchRemoteToLocal(remoteBranch: string): Promise<void>;
  /** 指定ブランチの linked worktree を path に作成する（git worktree add）。
   *  ローカルブランチ名はそのまま、フルのリモート追跡ref（"origin/x"）は明示的に
   *  -b/--track、それ以外の短縮名は git 自身の DWIM でトラッキングを設定する。 */
  addWorktree(path: string, branch: string): Promise<void>;
  /** 新規ブランチと linked worktree を 1 回の git worktree add -b で作成する。 */
  createWorktree(path: string, branch: string): Promise<void>;
  removeWorktree(path: string): Promise<void>;
  /** linked worktree を含む全 worktree の一覧（git worktree list --porcelain）。
   *  先頭がメイン worktree。現在開いているリポジトリ自身は isCurrent=true。 */
  listWorktrees(repoPath: string): Promise<WorktreeEntry[]>;

  // ── コミット操作（グラフ右クリック、§7）──
  /** 現在のブランチを指定コミットまで reset（soft/mixed/hard） */
  resetTo(commit: CommitId, mode: "soft" | "mixed" | "hard"): Promise<void>;
  /** このコミットを打ち消し（git revert --no-edit） */
  revertCommit(commit: CommitId): Promise<void>;
  cherryPick(commit: CommitId): Promise<void>;
  /** detached HEAD で checkout */
  checkoutCommit(commit: CommitId): Promise<void>;
  /** ここにタグを作成（target 未指定なら HEAD） */
  createTag(name: string, target?: CommitId): Promise<void>;
  /** タグを削除（git tag -d） */
  deleteTag(name: string): Promise<void>;

  // ── fan-out 逆マージ（§6）──
  /** 非破壊プレビュー：source を各 target にマージした場合の結果（ff/clean/conflict/up-to-date） */
  mergePreview(source: string, targets: string[]): Promise<MergePreview[]>;
  /** 実行：clean/ff な target だけ worktree でマージ、push=true で一括 push。conflict はスキップ */
  fanoutMerge(source: string, targets: string[], push: boolean): Promise<FanoutResult[]>;
  pushBranches(branches: string[]): Promise<import("../domain/types").BranchPushResult[]>;

  // ── タグ / スタッシュ（§6, §7）──
  tags(): Promise<Tag[]>;
  stashes(): Promise<Stash[]>;
  /** stash 作成。paths を渡すとそのファイルのみ（git stash push -- <paths>）、未指定なら全体。 */
  stashCreate(message?: string, includeUntracked?: boolean, paths?: string[]): Promise<void>;
  stashApply(index: number): Promise<void>;
  stashPop(index: number): Promise<void>;
  stashDrop(index: number): Promise<void>;
  /** 退避リストを全消去（git stash clear）。復元不可なので UI 側で確認を取る。 */
  stashClear(): Promise<void>;
  /** 表示 refs に対する総コミット数（N/total 表示用）。未指定=現在の履歴範囲 */
  commitCount(refs?: string[]): Promise<number>;

  // ── ファイル編集（軽い編集モーダル、§2）──
  writeFile(path: string, content: string): Promise<void>;

  // ── リポジトリ設定：config / remote（§10, §11）──
  /** git config 取得（未設定は null）。global=true でグローバル */
  getConfig(key: string, opts?: { global?: boolean }): Promise<string | null>;
  setConfig(key: string, value: string, opts?: { global?: boolean }): Promise<void>;
  /** git config のスコープ別ファイルを生テキストで読む（#2 設定編集）。存在しなければ content="" */
  readConfigFile(scope: ConfigScope): Promise<ConfigFile>;
  /** git config のスコープ別ファイルを生テキストで書く（system は権限不足で失敗しうる） */
  writeConfigFile(scope: ConfigScope, content: string): Promise<void>;
  /** git config の有効値ビュー（キー×scope＋勝ち値）。#2 の重複解決一覧用 */
  configEntries(): Promise<ConfigEntry[]>;
  remotes(): Promise<Remote[]>;
  addRemote(name: string, url: string): Promise<void>;
  removeRemote(name: string): Promise<void>;
  setRemoteUrl(name: string, url: string): Promise<void>;
  /** 未知 host を known_hosts に追加（ssh-keyscan）→ 再試行用（§10 host-key ダイアログ） */
  addKnownHost(host: string): Promise<void>;
  /** ~/.ssh の公開鍵一覧（§10） */
  sshKeys(): Promise<SshKey[]>;
  /** SSH 鍵を生成（ssh-keygen -t <type> -f ~/.ssh/<name>）。同名が既存ならエラー */
  sshKeygen(opts: {
    name: string;
    type: "ed25519" | "rsa";
    comment?: string;
    passphrase?: string;
    /** 鍵長（rsa のみ有効。例 2048/4096）。ed25519 は固定長なので無視される */
    bits?: number;
  }): Promise<void>;
  /** ~/.ssh/config を読む（無ければ空文字） */
  readSshConfig(): Promise<string>;
  /** ~/.ssh/config を書き込む */
  writeSshConfig(content: string): Promise<void>;
  /** known_hosts に登録済みのホスト名一覧（best-effort、ハッシュ化行は列挙不可） */
  knownHostsList(): Promise<string[]>;
  /** git config に残る壊れた外部 diff/textconv ドライバ設定（§17 UX）。空 = 全部健全。
   *  アプリの diff 表示自体は --no-ext-diff で影響を受けないが、コマンドラインの
   *  `git diff` は壊れたままになるため、ユーザーへの通知に使う。 */
  brokenDiffDrivers(): Promise<BrokenDiffDriver[]>;

  // ── 改行コード ゾンビ差分（§11）──
  eolInfo(paths?: string[]): Promise<EolEntry[]>;
  /** git add --renormalize（ゾンビ差分の決定打）*/
  renormalize(paths?: string[]): Promise<void>;

  // ── 操作ログ（§12 監査ログ。ディスク永続・repo 非依存）──
  /** アプリが実行した git コマンドの履歴（新しい順、既定 limit=200）。認証情報はマスク済み */
  commandHistory(limit?: number): Promise<CommandLogEntry[]>;
  /** 進行中マージ（MERGE_HEAD あり）かどうか。競合0件でもマージ確定前は true。
   *  コンフリクト解決 UI を「マージ中は表示継続」する判定に使う。 */
  mergeInProgress(): Promise<boolean>;
  /** 進行中マージを中止する（git merge --abort）。マージ前の状態に戻す。 */
  mergeAbort(): Promise<void>;

  // ── OS 連携：プログラムで開く ──
  /** 作業ツリーのファイルをアプリケーションで開く（ファイル行の右クリック「プログラムで開く」）。
   *  app=null なら OS 既定のハンドラ（reveal 等と同じ tauri-plugin-opener 経由）、
   *  app=exe パスならその実行ファイルにファイルパスを引数として渡して直接起動する。
   *  path はディスク上の絶対パス（呼び出し側でリポジトリルートと結合済みであること）。 */
  openPathWith(path: string, app: string | null): Promise<void>;

  // ── OS 連携：ブラウザで開く（ホストマッピングの到達性確認） ──
  /** 指定 URL への軽量な到達性プローブ（「ブラウザで開く」のホストマッピング自動登録用）。
   *  HTTP ステータス < 400 が短時間で返れば true。ネットワーク失敗・タイムアウト・不正 URL は
   *  すべて false に丸め、決して throw しない（best-effort。クローン完了処理を巻き込まない）。 */
  probeUrl(url: string): Promise<boolean>;
}
