//! Git バックエンドの契約。
//! 実装方針：libgit2 は使わず `git` バイナリを子プロセス実行して出力をパースする
//! （設計メモ §1）。trait は同期（ブロッキング）で定義し、Tauri command 側で
//! `tokio::task::spawn_blocking` に載せる。実装は SubAgent が git/process.rs 等に書く。
#![allow(dead_code)]

use serde::{Deserialize, Serialize};

use crate::domain::*;

pub mod cli;
pub mod error;
pub mod exec;
pub mod parse;

// ── エラー翻訳層（§17、src/domain/errors.ts と対応）──────────

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum GitErrorKind {
    /// UIで不要になった読取ジョブをキャンセルした。ユーザー向けエラー表示は不要。
    Canceled,
    UncommittedChangesBlockSwitch,
    /// マージ進行中（MERGE_HEAD あり）でブランチを切り替えられない。
    MergeInProgress,
    /// 安全なブランチ削除（-d）が、未マージのため拒否された。
    BranchNotFullyMerged,
    MergeConflict,
    LineEndingZombie,
    AuthRequired,
    HostKeyUnknown,
    NothingToCommit,
    DetachedHead,
    NetworkError,
    NotARepository,
    IndexLockExists,
    /// 現在ブランチに upstream（追跡先）が無く pull/push できない。
    NoUpstream,
    Unknown,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitAction {
    pub id: String,
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub danger: Option<bool>,
}

/// フロントへ返すエラー。生の git 文言は message に出さず raw に隠す。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitError {
    pub kind: GitErrorKind,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub raw: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub actions: Vec<GitAction>,
}

impl std::fmt::Display for GitError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.message)
    }
}
impl std::error::Error for GitError {}

pub type GitResult<T> = Result<T, GitError>;

// ── 入力オプション（src/services/WorkspaceService.ts と対応）──

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LogOptions {
    pub skip: u32,
    pub limit: u32,
    #[serde(default)]
    pub refs: Option<Vec<String>>,
    #[serde(default)]
    pub grep: Option<String>,
    #[serde(default)]
    pub author: Option<String>,
    #[serde(default)]
    pub path: Option<String>,
    #[serde(default)]
    pub since: Option<String>,
    #[serde(default)]
    pub until: Option<String>,
    /// pickaxe 内容検索の語（空/None = 無効）
    #[serde(default)]
    pub pickaxe: Option<String>,
    /// pickaxe モード（既定 AddRemove = -S）
    #[serde(default)]
    pub pickaxe_mode: Option<PickaxeMode>,
    /// リネーム追従（--follow）。path 単一時のみ有効
    #[serde(default)]
    pub follow: Option<bool>,
    /// 正規表現モード：grep を -E（拡張正規表現）、pickaxe を --pickaxe-regex にする
    #[serde(default)]
    pub regex: Option<bool>,
}

/// pickaxe 内容検索のモード。
/// AddRemove=-S（その語の出現数が変わった＝登場/消滅したコミット）
/// Modify=-G（追加/削除行が語に一致＝書き換え含め触れた全コミット）
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PickaxeMode {
    AddRemove,
    Modify,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitInput {
    pub message: String,
    #[serde(default)]
    pub amend: Option<bool>,
    #[serde(default)]
    pub sign: Option<bool>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SwitchConflictPolicy {
    Stash,
    Keep,
    Discard,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SwitchOptions {
    #[serde(default)]
    pub on_conflict: Option<SwitchConflictPolicy>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PullOptions {
    #[serde(default)]
    pub rebase: Option<bool>,
    #[serde(default)]
    pub remote: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PushOptions {
    #[serde(default)]
    pub remote: Option<String>,
    #[serde(default)]
    pub set_upstream: Option<bool>,
    #[serde(default)]
    pub force: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloneOptions {
    pub url: String,
    /// クローン先ディレクトリ（完成パス）
    pub path: String,
    #[serde(default)]
    pub sparse: Option<bool>,
    #[serde(default)]
    pub depth: Option<u32>,
    #[serde(default)]
    pub recursive: Option<bool>,
}

/// `git clone` の引数を `CloneOptions` から組み立てる。一括版の `clone`（cli.rs）と
/// ストリーミング版の `clone_with_progress`（clone_progress.rs）の両方から使う共有ロジック。
/// `progress=true` で `--progress` を足す（非 TTY でも git に進捗を stderr へ出させるため）。
pub fn build_clone_args(opts: &CloneOptions, progress: bool) -> Vec<String> {
    let mut args: Vec<String> = vec!["clone".into()];
    if progress {
        args.push("--progress".into());
    }
    if opts.sparse.unwrap_or(false) {
        args.push("--sparse".into());
    }
    if let Some(depth) = opts.depth {
        args.push("--depth".into());
        args.push(depth.to_string());
    }
    if opts.recursive.unwrap_or(false) {
        args.push("--recurse-submodules".into());
    }
    args.push(opts.url.clone());
    args.push(opts.path.clone());
    args
}

// ── サービス契約 ─────────────────────────────────────────

/// 1リポジトリに対する操作。実装は git 子プロセスを叩く。
/// すべてブロッキング。command 層で spawn_blocking に載せること。
pub trait GitService: Send + Sync {
    // リポジトリ
    fn open_repo(&self, path: &str) -> GitResult<RepoInfo>;
    fn current_repo(&self) -> GitResult<Option<RepoInfo>>;
    /// clone（§1）。※Clone トレイトと衝突しないよう clone_repo 命名。
    fn clone_repo(&self, opts: &CloneOptions) -> GitResult<RepoInfo>;
    /// git init（§1）。指定フォルダを初期化。
    fn init(&self, path: &str) -> GitResult<RepoInfo>;
    /// 残存した `.git/index.lock` を削除する（stale ロック復旧、§17）。存在しなければ何もしない。
    fn remove_index_lock(&self) -> GitResult<()>;

    // 履歴 / グラフ（§3）
    fn log(&self, opts: &LogOptions) -> GitResult<Vec<Commit>>;
    /// 追跡ファイルのパス一覧。ref=None は作業ツリー（git ls-files）、Some は ref のツリー
    /// （git ls-tree -r --name-only <ref>）。検索モーダルのパス候補用。
    fn list_files(&self, r#ref: Option<&str>) -> GitResult<Vec<String>>;

    /// 閲覧モード（Browse / View mode）の Explorer ツリー用に、作業ツリー上の 1 ディレクトリを
    /// 遅延列挙する。`rel_path` はリポジトリルートからの相対パス（"" or "/" でルート）。
    /// `.git` ディレクトリは除外し、ディレクトリ先・名前昇順で返す。`..` を含む等の
    /// ルート外へ抜けるパスは拒否する（NotARepository/Unknown で弾く）。
    fn browse_list_dir(&self, rel_path: &str) -> GitResult<Vec<DirEntry>>;
    /// Explorer の「すべて」モードで検索・除外するため、作業ツリー上の全ファイルを返す。
    /// Git 管理状態や .gitignore は考慮せず、`.git` だけを除外する。
    fn browse_list_files(&self) -> GitResult<Vec<String>>;

    // status（§5, §14）
    fn status(&self) -> GitResult<WorkingStatus>;

    // 差分（§4）
    fn diff(&self, spec: &DiffSpec) -> GitResult<Vec<FileDiff>>;
    fn diff_files(&self, spec: &DiffSpec) -> GitResult<Vec<FileDiffSummary>>;
    /// マージコミットの `--remerge-diff` に含まれるパス。非マージなら空。
    fn remerge_diff_paths(&self, commit: &str) -> GitResult<Vec<String>>;
    /// 内容を読み込まず、指定 ref にあるファイルのバイト数を返す。
    fn file_size(&self, path: &str, r#ref: &ContentRef) -> GitResult<u64>;
    fn file_content(&self, path: &str, r#ref: &ContentRef) -> GitResult<FileContent>;
    /// バイナリ判定/サイズ上限で `file_content` が中身を省略したファイルを、
    /// それでもテキストとして読む（ユーザーが明示的に「開く」を選んだとき用）。
    /// 10MB 超は omitted=true のまま返し、開かせない。
    fn file_content_force_text(&self, path: &str, r#ref: &ContentRef) -> GitResult<FileContent>;
    /// リポジトリ全体のファイル内容検索（Ctrl+Shift+F）。`git grep` ベース。
    /// ヒット 0 件はエラーではなく空結果。上限に達したら truncated=true。
    fn grep(&self, query: &GrepQuery) -> GitResult<GrepResult>;
    /// 画像/動画プレビュー用：指定 ref のファイルを data URL で返す。無い/大きすぎるなら None。
    fn file_data_url(&self, path: &str, r#ref: &ContentRef) -> GitResult<Option<String>>;
    /// スプレッドシート(.xlsx/.xlsm) を正規化モデルにパースして返す（Excel差分ビューア設計.md）。
    /// blob バイトの取得は file_content / file_data_url と同じ経路（ContentRef → show_bytes_or_empty）。
    /// OOXML でない（旧 .xls 等）/ 破損時は unsupported=true のモデルを返す（エラーにしない）。
    fn spreadsheet_model(&self, path: &str, r#ref: &ContentRef) -> GitResult<SpreadsheetModel>;
    /// スプレッドシート内の1パーツ（xl/media の画像等）を base64 data URL で遅延取得（P2）。
    /// part_name は DrawingAnchor.media_name / MediaEntry.name（zip 内パス）。
    /// 存在しない/大きすぎる/MIME 不明なら None。
    fn spreadsheet_part(&self, path: &str, r#ref: &ContentRef, part_name: &str) -> GitResult<Option<String>>;
    /// 2 コミット/ブランチの共通祖先（git merge-base）。無関係な履歴なら None。
    /// ブランチ差分ビューアーの「分岐点」基準の全文取得に使う。
    fn merge_base(&self, a: &str, b: &str) -> GitResult<Option<CommitId>>;
    /// ローカルブランチ上にあるが、どのリモート追跡ref からも到達できないコミット（未push）。
    /// `git rev-list --branches --not --remotes` の結果。グラフでの未push色分けに使う。
    /// リモートが1つも無い等で判定できない場合も含め、非ゼロ終了は緩く空配列として扱う。
    fn unpushed_commits(&self) -> GitResult<Vec<CommitId>>;

    // ステージ / コミット（§5）
    fn stage(&self, paths: &[String]) -> GitResult<()>;
    /// 全変更をステージする。大量の pathspec をプロセス引数に展開しない。
    fn stage_all(&self) -> GitResult<()>;
    fn staged_size(&self) -> GitResult<u64>;
    fn staged_file_sizes(&self) -> GitResult<Vec<StagedFileSize>>;
    fn unstage(&self, paths: &[String]) -> GitResult<()>;
    /// 全変更をアンステージする。大量の pathspec をプロセス引数に展開しない。
    fn unstage_all(&self) -> GitResult<()>;
    fn discard(&self, paths: &[String]) -> GitResult<()>;
    fn delete_untracked(&self, paths: &[String]) -> GitResult<()>;
    fn clean_all(&self, paths: &[String]) -> GitResult<()>;
    /// hunk 単位ステージ等：unified diff patch を git apply で適用。
    /// cached=index（ステージ）、reverse=取り消し方向。patch は stdin で渡す。
    fn apply_patch(&self, patch: &str, cached: bool, reverse: bool) -> GitResult<()>;
    /// 指定コミット時点のファイル内容を作業ツリーへ復元（git restore --source=<source> --worktree）。
    fn restore_source(&self, paths: &[String], source: &str) -> GitResult<()>;
    fn commit(&self, input: &CommitInput) -> GitResult<CommitId>;

    // コンフリクト解決（§7）
    /// 競合ファイルを ours で解決：git checkout --ours -- <paths> ＋ git add
    fn resolve_ours(&self, paths: &[String]) -> GitResult<()>;
    /// 競合ファイルを theirs で解決：git checkout --theirs -- <paths> ＋ git add
    fn resolve_theirs(&self, paths: &[String]) -> GitResult<()>;
    /// 解決を取り消して競合マーカーを再生成：git checkout -m -- <paths>
    fn recreate_conflict(&self, paths: &[String]) -> GitResult<()>;
    /// 進行中マージの ours/theirs の名前
    fn conflict_sides(&self) -> GitResult<ConflictSides>;
    /// 進行中マージ（MERGE_HEAD あり）かどうか。競合0件でもマージ確定前は true。
    /// コンフリクト解決 UI の表示継続（マーカー再生成の導線維持）判定に使う。
    fn merge_in_progress(&self) -> GitResult<bool>;
    /// 進行中マージを中止する（git merge --abort）。マージ前の HEAD/作業ツリーに戻す。
    fn merge_abort(&self) -> GitResult<()>;

    // ブランチ / リモート（§6）
    fn branches(&self) -> GitResult<Vec<Branch>>;
    fn create_branch(&self, name: &str, from: Option<&str>) -> GitResult<()>;
    fn switch_branch(&self, name: &str, opts: &SwitchOptions) -> GitResult<()>;
    /// ブランチ名を変更（git branch -m <old> <new>）
    fn rename_branch(&self, old: &str, new: &str) -> GitResult<()>;
    /// ブランチを削除（git branch -d、force=true で -D）
    fn delete_branch(&self, name: &str, force: bool) -> GitResult<()>;
    fn fetch(&self, remote: Option<&str>) -> GitResult<()>;
    fn pull(&self, opts: &PullOptions) -> GitResult<()>;
    fn push(&self, opts: &PushOptions) -> GitResult<()>;
    /// 右クリックしたブランチを現在のブランチにマージ
    fn merge(&self, branch: &str) -> GitResult<()>;
    /// ブランチを upstream の最新に FF 更新（checkout せず）: git fetch <remote> <branch>:<branch>
    fn update_branch(&self, branch: &str) -> GitResult<()>;
    /// リモート追跡ブランチ（例 "origin/foo"）を対応するローカルブランチへ FF-only で取り込む
    /// （checkout しない = Switch しない。ローカルが無ければ作成）。「複数のブランチを最新にする」用。
    fn fetch_remote_to_local(&self, remote_branch: &str) -> GitResult<()>;
    /// 指定ブランチの linked worktree を `path` に作成する（`git worktree add`）。
    /// ローカルブランチ名ならそのまま `git worktree add <path> <branch>`。
    /// フルのリモート追跡 ref（例 "origin/feature/x"）が渡された場合は detached HEAD に
    /// なってしまうため `-b <localName> --track` を付けて明示的にトラッキングブランチを作る。
    /// 短縮名（例 "feature/x"、フロントの localTrackingName 済み）はローカルブランチが
    /// 無くても git 自身の DWIM（`git switch` と同じ）が一意なリモート追跡ブランチを
    /// 見つけてトラッキングを設定する。
    fn add_worktree(&self, path: &str, branch: &str) -> GitResult<()>;
    /// ブランチ新規作成と worktree 作成を単一コマンドで行う。作成先が不正でもブランチだけを
    /// 残さないため、再試行時に「既にブランチがある」とはならない。
    fn create_worktree(&self, path: &str, branch: &str) -> GitResult<()>;
    fn remove_worktree(&self, path: &str) -> GitResult<()>;
    /// linked worktree を含む全 worktree の一覧（`git worktree list --porcelain`）。
    /// 先頭がメイン worktree。照会先（このサービスの repo_path）自身のエントリには
    /// is_current=true を立てる（パスは正規化して比較、Windows は大小無視）。
    fn worktree_list(&self) -> GitResult<Vec<WorktreeEntry>>;

    // コミット操作（グラフ右クリック、§7）
    fn reset_to(&self, commit: &str, mode: &str) -> GitResult<()>; // soft|mixed|hard
    fn revert_commit(&self, commit: &str) -> GitResult<()>;
    fn cherry_pick(&self, commit: &str) -> GitResult<()>;
    fn checkout_commit(&self, commit: &str) -> GitResult<()>;
    fn create_tag(&self, name: &str, target: Option<&str>) -> GitResult<()>;
    fn delete_tag(&self, name: &str) -> GitResult<()>;

    // fan-out 逆マージ（§6）
    /// 非破壊プレビュー：source を各 target にマージした場合の結果
    fn merge_preview(&self, source: &str, targets: &[String]) -> GitResult<Vec<MergePreview>>;
    /// 実行：clean/ff な target だけ worktree でマージ、push=true で一括 push
    fn fanout_merge(&self, source: &str, targets: &[String], push: bool) -> GitResult<Vec<FanoutResult>>;
    fn push_branches(&self, branches: &[String]) -> GitResult<Vec<BranchPushResult>>;

    // タグ / スタッシュ（§6, §7）
    fn tags(&self) -> GitResult<Vec<Tag>>;
    fn stashes(&self) -> GitResult<Vec<Stash>>;
    /// stash 作成。paths=Some でそのファイルのみ（git stash push -- <paths>）、None で全体。
    fn stash_create(&self, message: Option<&str>, include_untracked: bool, paths: Option<&[String]>) -> GitResult<()>;
    fn stash_apply(&self, index: u32) -> GitResult<()>;
    fn stash_pop(&self, index: u32) -> GitResult<()>;
    fn stash_drop(&self, index: u32) -> GitResult<()>;
    /// 退避リストを全消去（git stash clear）。復元不可なので確認はフロント側で取る。
    fn stash_clear(&self) -> GitResult<()>;
    /// 表示 refs に対する総コミット数（N/total 表示用）
    fn commit_count(&self, refs: Option<&[String]>) -> GitResult<u64>;

    // ファイル編集（軽い編集モーダル）
    fn write_file(&self, path: &str, content: &str) -> GitResult<()>;

    // リポジトリ設定：config / remote / known_hosts（§10, §11）
    fn get_config(&self, key: &str, global: bool) -> GitResult<Option<String>>;
    fn set_config(&self, key: &str, value: &str, global: bool) -> GitResult<()>;
    /// git config のスコープ別ファイルを生テキストで読む（#2）。scope=local|global|system。無ければ content=""。
    fn read_config_file(&self, scope: &str) -> GitResult<ConfigFile>;
    /// git config のスコープ別ファイルを生テキストで書く。system は権限不足で Err になりうる。
    fn write_config_file(&self, scope: &str, content: &str) -> GitResult<()>;
    /// git config の有効値ビュー（#2）。`git config --list --show-origin --show-scope` を集約し、
    /// キーごとに system/global/local の値と「効いている値・その scope」を返す（key 昇順）。
    fn config_entries(&self) -> GitResult<Vec<ConfigEntry>>;
    fn remotes(&self) -> GitResult<Vec<Remote>>;
    fn add_remote(&self, name: &str, url: &str) -> GitResult<()>;
    fn remove_remote(&self, name: &str) -> GitResult<()>;
    fn set_remote_url(&self, name: &str, url: &str) -> GitResult<()>;
    /// 未知 host を known_hosts に追加（ssh-keyscan）→ host-key ダイアログの「追加して再試行」用
    fn add_known_host(&self, host: &str) -> GitResult<()>;
    /// ~/.ssh の公開鍵一覧（§10）。リポジトリ非依存。
    fn ssh_keys(&self) -> GitResult<Vec<SshKey>>;
    /// SSH 鍵を生成（ssh-keygen）。同名が既存ならエラー（上書きプロンプトで固まらないよう事前チェック）。
    fn ssh_keygen(
        &self,
        name: &str,
        key_type: &str,
        comment: Option<&str>,
        passphrase: Option<&str>,
        bits: Option<u32>,
    ) -> GitResult<()>;
    /// ~/.ssh/config を読む（無ければ空文字）。
    fn read_ssh_config(&self) -> GitResult<String>;
    /// ~/.ssh/config を書き込む。
    fn write_ssh_config(&self, content: &str) -> GitResult<()>;
    /// known_hosts の登録済みホスト名（best-effort、ハッシュ化行は除外）。リポジトリ非依存。
    fn known_hosts_list(&self) -> GitResult<Vec<String>>;

    /// git config に残る壊れた外部 diff/textconv ドライバ設定を検出する（§17 UX）。
    /// `diff.<name>.command` / `diff.<name>.textconv`（repo+global）を列挙し、
    /// 参照先の実行ファイルが見つからないものだけを返す（空 = 全部健全）。
    /// アプリ自体の diff 表示は `--no-ext-diff` で影響を受けないが、コマンドラインの
    /// `git diff` は壊れたままになるため、ユーザーへの通知に使う。
    fn broken_diff_drivers(&self) -> GitResult<Vec<BrokenDiffDriver>>;

    // 改行コード ゾンビ差分（§11）
    fn eol_info(&self, paths: Option<&[String]>) -> GitResult<Vec<EolEntry>>;
    fn renormalize(&self, paths: Option<&[String]>) -> GitResult<()>;
}
