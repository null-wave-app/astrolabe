//! Tauri コマンド層。`GitService` はブロッキング実装のため
//! `tauri::async_runtime::spawn_blocking` に載せてから `invoke` に公開する。
#![allow(dead_code)]

use std::path::Path;
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::domain::*;
use crate::git::cli::GitCli;
use crate::git::*;
use crate::jobs::JobRegistry;

// Captured by the Tauri setup hook, immediately after the native app/webview has
// been constructed. The frontend uses the UNIX epoch value with performance.timeOrigin
// to report the native-to-HTML interval without adding a persistent telemetry path.
static NATIVE_RUN_ENTRY_EPOCH_MS: OnceLock<u64> = OnceLock::new();
static NATIVE_SETUP_EPOCH_MS: OnceLock<u64> = OnceLock::new();

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StartupNativeTiming {
    pub run_entry_ms: u64,
    pub setup_ms: u64,
}

pub fn record_native_run_entry_epoch_ms() {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis().min(u64::MAX as u128) as u64)
        .unwrap_or(0);
    let _ = NATIVE_RUN_ENTRY_EPOCH_MS.set(now);
}

pub fn record_native_setup_epoch_ms() {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis().min(u64::MAX as u128) as u64)
        .unwrap_or(0);
    let _ = NATIVE_SETUP_EPOCH_MS.set(now);
}

#[tauri::command]
pub fn startup_native_timing() -> StartupNativeTiming {
    StartupNativeTiming {
        run_entry_ms: NATIVE_RUN_ENTRY_EPOCH_MS.get().copied().unwrap_or(0),
        setup_ms: NATIVE_SETUP_EPOCH_MS.get().copied().unwrap_or(0),
    }
}

/// 現在開いているリポジトリを保持するアプリ状態（`.manage(...)` で登録する）。
#[derive(Default)]
pub struct AppState {
    pub git: Mutex<Option<GitCli>>,
    /// `clone_with_progress` のキャンセル要求フラグ（§1）。
    /// `clone_with_progress` 開始時に `false` にリセットし、`cancel_clone` が `true` にする。
    /// `Arc<AtomicBool>` は `Default` 実装済みなので `AppState` の `derive(Default)` はそのまま使える。
    pub jobs: JobRegistry,
    /// 前回のセッションが正常終了マーカーを残さずに終わっていたか（＝クラッシュ疑い）。
    /// 監査ログの末尾を起動時に一度だけ調べて確定させる（`Default` では false）。
    pub previous_session_crashed: bool,
}

fn not_open_error() -> GitError {
    GitError {
        kind: GitErrorKind::NotARepository,
        message: "リポジトリが開かれていません。先にフォルダを開いてください。".into(),
        raw: None,
        actions: vec![],
    }
}

/// `spawn_blocking` のJoinError（タスクpanic/ランタイム停止）を、invokeへ安全に返せる
/// `GitError` へ変換する。ブロッキング側が返したGitErrorはそのまま維持する。
trait GitTaskResultExt<T> {
    fn into_git_result(self) -> Result<T, GitError>;
}

impl<T, E: std::fmt::Display> GitTaskResultExt<T> for Result<Result<T, GitError>, E> {
    fn into_git_result(self) -> Result<T, GitError> {
        self.map_err(|error| GitError {
            kind: GitErrorKind::Unknown,
            message: "内部処理中に予期しないエラーが発生しました。".into(),
            raw: Some(error.to_string()),
            actions: vec![],
        })?
    }
}

/// state からリポジトリパスを取り出し、新しい `GitCli`（軽量: PathBuf の複製のみ）を作る。
/// 実際の git 呼び出しは呼び出し元で spawn_blocking に載せること。
fn get_cli(state: &tauri::State<'_, AppState>) -> Result<GitCli, GitError> {
    let guard = state.git.lock().unwrap();
    match &*guard {
        Some(cli) => Ok(GitCli::new(cli.repo_path.clone())),
        None => Err(not_open_error()),
    }
}

/// 破壊的操作の確認が別タブへの切替をまたいでいないことを確認してから CLI を返す。
/// canonicalize できない場合も、区切り文字と Windows の大小差だけは吸収して比較する。
fn get_cli_for_repo(
    state: &tauri::State<'_, AppState>,
    expected_repo_path: Option<&str>,
) -> Result<GitCli, GitError> {
    let cli = get_cli(state)?;
    let Some(expected) = expected_repo_path else {
        return Ok(cli);
    };

    let normalize = |path: &Path| {
        let canonical = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
        let normalized = canonical.to_string_lossy().replace('\\', "/");
        #[cfg(windows)]
        {
            normalized.to_lowercase()
        }
        #[cfg(not(windows))]
        {
            normalized
        }
    };
    if normalize(&cli.repo_path) != normalize(Path::new(expected)) {
        return Err(GitError {
            kind: GitErrorKind::Unknown,
            message: "リポジトリが切り替わったため、ブランチ削除を中止しました。現在のリポジトリで再度実行してください。".into(),
            raw: None,
            actions: vec![],
        });
    }
    Ok(cli)
}


/// 起動直後の導線用。リポジトリを開く前でも Git の有無だけを確認する。
#[tauri::command]
pub async fn git_available() -> bool {
    // The version probe starts a child process. A synchronous Tauri command would
    // block the WebView's main thread and queue unrelated startup IPC behind it.
    tauri::async_runtime::spawn_blocking(|| {
        crate::git::exec::run_git_no_cwd(&["--version"])
            .map(|output| output.success)
            .unwrap_or(false)
    })
    .await
    .unwrap_or(false)
}

#[tauri::command]
pub async fn open_repo(
    state: tauri::State<'_, AppState>,
    path: String,
) -> Result<RepoInfo, GitError> {
    let (cli, info) = tauri::async_runtime::spawn_blocking(move || {
        let cli = GitCli::new(path.clone());
        let info = cli.open_repo(&path)?;
        Ok::<_, GitError>((cli, info))
    })
    .await
    .into_git_result()?;

    *state.git.lock().unwrap() = Some(cli);
    Ok(info)
}

#[tauri::command]
pub async fn clone(
    state: tauri::State<'_, AppState>,
    opts: CloneOptions,
) -> Result<RepoInfo, GitError> {
    let path = opts.path.clone();
    let (cli, info) = crate::command_log::spawn_operation(true, move || {
        let cli = GitCli::new(path);
        let info = cli.clone_repo(&opts)?;
        Ok::<_, GitError>((cli, info))
    })
    .await
    .into_git_result()?;

    *state.git.lock().unwrap() = Some(cli);
    Ok(info)
}

/// 実行中の `clone_with_progress` にキャンセルを要求する（§1）。
/// フラグを立てるだけの同期処理なので `spawn_blocking` は不要。
/// 実際の停止（`child.kill()`）は `clone_progress::run_blocking` の読み取りループが行う。
#[tauri::command]
pub async fn cancel_clone(state: tauri::State<'_, AppState>) -> Result<(), GitError> {
    state.jobs.cancel("clone");
    Ok(())
}

#[tauri::command]
pub async fn cancel_job(state: tauri::State<'_, AppState>, job_id: String) -> Result<(), GitError> {
    state.jobs.cancel(&job_id);
    Ok(())
}

#[tauri::command]
pub async fn init(state: tauri::State<'_, AppState>, path: String) -> Result<RepoInfo, GitError> {
    let (cli, info) = crate::command_log::spawn_operation(true, move || {
        let cli = GitCli::new(path.clone());
        let info = cli.init(&path)?;
        Ok::<_, GitError>((cli, info))
    })
    .await
    .into_git_result()?;

    *state.git.lock().unwrap() = Some(cli);
    Ok(info)
}

#[tauri::command]
pub async fn remove_index_lock(state: tauri::State<'_, AppState>) -> Result<(), GitError> {
    let cli = get_cli(&state)?;
    crate::command_log::spawn_operation(true, move || cli.remove_index_lock())
        .await
        .into_git_result()
}

#[tauri::command]
pub async fn current_repo(state: tauri::State<'_, AppState>) -> Result<Option<RepoInfo>, GitError> {
    let cli = {
        let guard = state.git.lock().unwrap();
        match &*guard {
            Some(cli) => GitCli::new(cli.repo_path.clone()),
            None => return Ok(None),
        }
    };
    tauri::async_runtime::spawn_blocking(move || cli.current_repo())
        .await
        .into_git_result()
}

#[tauri::command]
pub async fn log(
    state: tauri::State<'_, AppState>,
    opts: LogOptions,
) -> Result<Vec<Commit>, GitError> {
    let cli = get_cli(&state)?;
    tauri::async_runtime::spawn_blocking(move || cli.log(&opts))
        .await
        .into_git_result()
}

#[tauri::command]
pub async fn list_files(
    state: tauri::State<'_, AppState>,
    r#ref: Option<String>,
) -> Result<Vec<String>, GitError> {
    let cli = get_cli(&state)?;
    tauri::async_runtime::spawn_blocking(move || cli.list_files(r#ref.as_deref()))
        .await
        .into_git_result()
}

#[tauri::command]
pub async fn browse_list_dir(
    state: tauri::State<'_, AppState>,
    rel_path: String,
) -> Result<Vec<DirEntry>, GitError> {
    let cli = get_cli(&state)?;
    tauri::async_runtime::spawn_blocking(move || cli.browse_list_dir(&rel_path))
        .await
        .into_git_result()
}

#[tauri::command]
pub async fn browse_list_files(
    state: tauri::State<'_, AppState>,
) -> Result<Vec<String>, GitError> {
    let cli = get_cli(&state)?;
    tauri::async_runtime::spawn_blocking(move || cli.browse_list_files())
        .await
        .into_git_result()
}

#[tauri::command]
pub async fn status(
    state: tauri::State<'_, AppState>,
    repo_path: Option<String>,
) -> Result<WorkingStatus, GitError> {
    let cli = match repo_path {
        Some(path) => GitCli::new(path),
        None => get_cli(&state)?,
    };
    tauri::async_runtime::spawn_blocking(move || cli.status())
        .await
        .into_git_result()
}

#[tauri::command]
pub async fn diff(
    state: tauri::State<'_, AppState>,
    spec: DiffSpec,
    job_id: String,
) -> Result<Vec<FileDiff>, GitError> {
    let cli = get_cli(&state)?;
    let cancel = state.jobs.start(job_id.clone());
    let result =
        tauri::async_runtime::spawn_blocking(move || cli.diff_cancelable(&spec, &cancel)).await;
    state.jobs.finish(&job_id);
    result.into_git_result()
}

#[tauri::command]
pub async fn diff_files(
    state: tauri::State<'_, AppState>,
    spec: DiffSpec,
    job_id: String,
) -> Result<Vec<FileDiffSummary>, GitError> {
    let cli = get_cli(&state)?;
    let cancel = state.jobs.start(job_id.clone());
    let result =
        tauri::async_runtime::spawn_blocking(move || cli.diff_files_cancelable(&spec, &cancel))
            .await;
    state.jobs.finish(&job_id);
    result.into_git_result()
}

#[tauri::command]
pub async fn remerge_diff_paths(
    state: tauri::State<'_, AppState>,
    commit: String,
) -> Result<Vec<String>, GitError> {
    let cli = get_cli(&state)?;
    tauri::async_runtime::spawn_blocking(move || cli.remerge_diff_paths(&commit))
        .await
        .into_git_result()
}

#[tauri::command]
pub async fn file_content(
    state: tauri::State<'_, AppState>,
    path: String,
    r#ref: ContentRef,
) -> Result<FileContent, GitError> {
    let cli = get_cli(&state)?;
    tauri::async_runtime::spawn_blocking(move || cli.file_content(&path, &r#ref))
        .await
        .into_git_result()
}

/// リポジトリ全体のファイル内容検索（Ctrl+Shift+F）。
#[tauri::command]
pub async fn grep(
    state: tauri::State<'_, AppState>,
    query: GrepQuery,
    job_id: String,
) -> Result<GrepResult, GitError> {
    let cli = get_cli(&state)?;
    let cancel = state.jobs.start(job_id.clone());
    let result =
        tauri::async_runtime::spawn_blocking(move || cli.grep_cancelable(&query, &cancel)).await;
    state.jobs.finish(&job_id);
    result.into_git_result()
}

#[tauri::command]
pub async fn file_size(
    state: tauri::State<'_, AppState>,
    path: String,
    r#ref: ContentRef,
) -> Result<u64, GitError> {
    let cli = get_cli(&state)?;
    tauri::async_runtime::spawn_blocking(move || cli.file_size(&path, &r#ref))
        .await
        .into_git_result()
}

#[tauri::command]
pub async fn file_content_force_text(
    state: tauri::State<'_, AppState>,
    path: String,
    r#ref: ContentRef,
) -> Result<FileContent, GitError> {
    let cli = get_cli(&state)?;
    tauri::async_runtime::spawn_blocking(move || cli.file_content_force_text(&path, &r#ref))
        .await
        .into_git_result()
}

#[tauri::command]
pub async fn file_data_url(
    state: tauri::State<'_, AppState>,
    path: String,
    r#ref: ContentRef,
) -> Result<Option<String>, GitError> {
    let cli = get_cli(&state)?;
    tauri::async_runtime::spawn_blocking(move || cli.file_data_url(&path, &r#ref))
        .await
        .into_git_result()
}

#[tauri::command]
pub async fn file_psd_bytes(
    state: tauri::State<'_, AppState>,
    path: String,
    r#ref: ContentRef,
) -> Result<tauri::ipc::Response, GitError> {
    let cli = get_cli(&state)?;
    tauri::async_runtime::spawn_blocking(move || cli.file_psd_bytes(&path, &r#ref))
        .await
        .into_git_result()
        .map(tauri::ipc::Response::new)
}

#[tauri::command]
pub async fn spreadsheet_model(
    state: tauri::State<'_, AppState>,
    path: String,
    r#ref: ContentRef,
    job_id: String,
) -> Result<SpreadsheetModel, GitError> {
    let cli = get_cli(&state)?;
    let cancel = state.jobs.start(job_id.clone());
    let result = tauri::async_runtime::spawn_blocking(move || {
        cli.spreadsheet_model_cancelable(&path, &r#ref, &cancel)
    })
    .await;
    state.jobs.finish(&job_id);
    result.into_git_result()
}

#[tauri::command]
pub async fn spreadsheet_part(
    state: tauri::State<'_, AppState>,
    path: String,
    r#ref: ContentRef,
    part_name: String,
    job_id: String,
) -> Result<Option<String>, GitError> {
    let cli = get_cli(&state)?;
    let cancel = state.jobs.start(job_id.clone());
    let result = tauri::async_runtime::spawn_blocking(move || {
        cli.spreadsheet_part_cancelable(&path, &r#ref, &part_name, &cancel)
    })
    .await;
    state.jobs.finish(&job_id);
    result.into_git_result()
}

#[tauri::command]
pub async fn merge_base(
    state: tauri::State<'_, AppState>,
    a: String,
    b: String,
) -> Result<Option<String>, GitError> {
    let cli = get_cli(&state)?;
    tauri::async_runtime::spawn_blocking(move || cli.merge_base(&a, &b))
        .await
        .into_git_result()
}

#[tauri::command]
pub async fn unpushed_commits(
    state: tauri::State<'_, AppState>,
) -> Result<Vec<CommitId>, GitError> {
    let cli = get_cli(&state)?;
    tauri::async_runtime::spawn_blocking(move || cli.unpushed_commits())
        .await
        .into_git_result()
}

#[tauri::command]
pub async fn stage(state: tauri::State<'_, AppState>, paths: Vec<String>) -> Result<(), GitError> {
    let cli = get_cli(&state)?;
    crate::command_log::spawn_operation(true, move || cli.stage(&paths))
        .await
        .into_git_result()
}

#[tauri::command]
pub async fn stage_all(state: tauri::State<'_, AppState>) -> Result<(), GitError> {
    let cli = get_cli(&state)?;
    crate::command_log::spawn_operation(true, move || cli.stage_all())
        .await
        .into_git_result()
}

#[tauri::command]
pub async fn staged_size(state: tauri::State<'_, AppState>) -> Result<u64, GitError> {
    let cli = get_cli(&state)?;
    tauri::async_runtime::spawn_blocking(move || cli.staged_size())
        .await
        .into_git_result()
}

#[tauri::command]
pub async fn staged_file_sizes(
    state: tauri::State<'_, AppState>,
) -> Result<Vec<StagedFileSize>, GitError> {
    let cli = get_cli(&state)?;
    tauri::async_runtime::spawn_blocking(move || cli.staged_file_sizes())
        .await
        .into_git_result()
}

#[tauri::command]
pub async fn unstage(
    state: tauri::State<'_, AppState>,
    paths: Vec<String>,
) -> Result<(), GitError> {
    let cli = get_cli(&state)?;
    crate::command_log::spawn_operation(true, move || cli.unstage(&paths))
        .await
        .into_git_result()
}

#[tauri::command]
pub async fn unstage_all(state: tauri::State<'_, AppState>) -> Result<(), GitError> {
    let cli = get_cli(&state)?;
    crate::command_log::spawn_operation(true, move || cli.unstage_all())
        .await
        .into_git_result()
}

#[tauri::command]
pub async fn discard(
    state: tauri::State<'_, AppState>,
    paths: Vec<String>,
) -> Result<(), GitError> {
    let cli = get_cli(&state)?;
    crate::command_log::spawn_operation(true, move || cli.discard(&paths))
        .await
        .into_git_result()
}

#[tauri::command]
pub async fn restore_source(
    state: tauri::State<'_, AppState>,
    paths: Vec<String>,
    source: String,
) -> Result<(), GitError> {
    let cli = get_cli(&state)?;
    crate::command_log::spawn_operation(true, move || cli.restore_source(&paths, &source))
        .await
        .into_git_result()
}

#[tauri::command]
pub async fn delete_untracked(
    state: tauri::State<'_, AppState>,
    paths: Vec<String>,
) -> Result<(), GitError> {
    let cli = get_cli(&state)?;
    crate::command_log::spawn_operation(true, move || cli.delete_untracked(&paths))
        .await
        .into_git_result()
}

#[tauri::command]
pub async fn clean_all(
    state: tauri::State<'_, AppState>,
    paths: Vec<String>,
) -> Result<(), GitError> {
    let cli = get_cli(&state)?;
    crate::command_log::spawn_operation(true, move || cli.clean_all(&paths))
        .await
        .into_git_result()
}

#[tauri::command]
pub async fn apply_patch(
    state: tauri::State<'_, AppState>,
    patch: String,
    cached: bool,
    reverse: bool,
) -> Result<(), GitError> {
    let cli = get_cli(&state)?;
    crate::command_log::spawn_operation(true, move || cli.apply_patch(&patch, cached, reverse))
        .await
        .into_git_result()
}

#[tauri::command]
pub async fn commit(
    state: tauri::State<'_, AppState>,
    input: CommitInput,
) -> Result<CommitId, GitError> {
    let cli = get_cli(&state)?;
    crate::command_log::spawn_operation(true, move || cli.commit(&input))
        .await
        .into_git_result()
}

#[tauri::command]
pub async fn resolve_ours(
    state: tauri::State<'_, AppState>,
    paths: Vec<String>,
) -> Result<(), GitError> {
    let cli = get_cli(&state)?;
    crate::command_log::spawn_operation(true, move || cli.resolve_ours(&paths))
        .await
        .into_git_result()
}

#[tauri::command]
pub async fn resolve_theirs(
    state: tauri::State<'_, AppState>,
    paths: Vec<String>,
) -> Result<(), GitError> {
    let cli = get_cli(&state)?;
    crate::command_log::spawn_operation(true, move || cli.resolve_theirs(&paths))
        .await
        .into_git_result()
}

#[tauri::command]
pub async fn recreate_conflict(
    state: tauri::State<'_, AppState>,
    paths: Vec<String>,
) -> Result<(), GitError> {
    let cli = get_cli(&state)?;
    crate::command_log::spawn_operation(true, move || cli.recreate_conflict(&paths))
        .await
        .into_git_result()
}

#[tauri::command]
pub async fn conflict_sides(state: tauri::State<'_, AppState>) -> Result<ConflictSides, GitError> {
    let cli = get_cli(&state)?;
    tauri::async_runtime::spawn_blocking(move || cli.conflict_sides())
        .await
        .into_git_result()
}

#[tauri::command]
pub async fn branches(state: tauri::State<'_, AppState>) -> Result<Vec<Branch>, GitError> {
    let cli = get_cli(&state)?;
    tauri::async_runtime::spawn_blocking(move || cli.branches())
        .await
        .into_git_result()
}

#[tauri::command]
pub async fn create_branch(
    state: tauri::State<'_, AppState>,
    name: String,
    from: Option<String>,
) -> Result<(), GitError> {
    let cli = get_cli(&state)?;
    crate::command_log::spawn_operation(true, move || cli.create_branch(&name, from.as_deref()))
        .await
        .into_git_result()
}

#[tauri::command]
pub async fn rename_branch(
    state: tauri::State<'_, AppState>,
    old_name: String,
    new_name: String,
) -> Result<(), GitError> {
    let cli = get_cli(&state)?;
    crate::command_log::spawn_operation(true, move || cli.rename_branch(&old_name, &new_name))
        .await
        .into_git_result()
}

#[tauri::command]
pub async fn delete_branch(
    state: tauri::State<'_, AppState>,
    name: String,
    force: bool,
    expected_repo_path: Option<String>,
) -> Result<(), GitError> {
    let cli = get_cli_for_repo(&state, expected_repo_path.as_deref())?;
    crate::command_log::spawn_operation(true, move || cli.delete_branch(&name, force))
        .await
        .into_git_result()
}

#[tauri::command]
pub async fn switch_branch(
    state: tauri::State<'_, AppState>,
    name: String,
    opts: Option<SwitchOptions>,
) -> Result<(), GitError> {
    let cli = get_cli(&state)?;
    let opts = opts.unwrap_or_default();
    crate::command_log::spawn_operation(true, move || cli.switch_branch(&name, &opts))
        .await
        .into_git_result()
}

#[tauri::command]
pub async fn fetch(
    state: tauri::State<'_, AppState>,
    remote: Option<String>,
    user_initiated: Option<bool>,
) -> Result<(), GitError> {
    let cli = get_cli(&state)?;
    crate::command_log::spawn_operation(user_initiated.unwrap_or(false), move || cli.fetch(remote.as_deref()))
        .await
        .into_git_result()
}

#[tauri::command]
pub async fn pull(
    state: tauri::State<'_, AppState>,
    opts: Option<PullOptions>,
    user_initiated: Option<bool>,
) -> Result<(), GitError> {
    let cli = get_cli(&state)?;
    let opts = opts.unwrap_or_default();
    crate::command_log::spawn_operation(user_initiated.unwrap_or(false), move || cli.pull(&opts))
        .await
        .into_git_result()
}

#[tauri::command]
pub async fn push(
    state: tauri::State<'_, AppState>,
    opts: Option<PushOptions>,
    user_initiated: Option<bool>,
) -> Result<(), GitError> {
    let cli = get_cli(&state)?;
    let opts = opts.unwrap_or_default();
    crate::command_log::spawn_operation(user_initiated.unwrap_or(false), move || cli.push(&opts))
        .await
        .into_git_result()
}

#[tauri::command]
pub async fn merge(state: tauri::State<'_, AppState>, branch: String) -> Result<(), GitError> {
    let cli = get_cli(&state)?;
    crate::command_log::spawn_operation(true, move || cli.merge(&branch))
        .await
        .into_git_result()
}

#[tauri::command]
pub async fn update_branch(
    state: tauri::State<'_, AppState>,
    branch: String,
) -> Result<(), GitError> {
    let cli = get_cli(&state)?;
    crate::command_log::spawn_operation(true, move || cli.update_branch(&branch))
        .await
        .into_git_result()
}

#[tauri::command]
pub async fn fetch_remote_to_local(
    state: tauri::State<'_, AppState>,
    remote_branch: String,
) -> Result<(), GitError> {
    let cli = get_cli(&state)?;
    crate::command_log::spawn_operation(true, move || cli.fetch_remote_to_local(&remote_branch))
        .await
        .into_git_result()
}

#[tauri::command]
pub async fn add_worktree(
    state: tauri::State<'_, AppState>,
    path: String,
    branch: String,
) -> Result<(), GitError> {
    let cli = get_cli(&state)?;
    crate::command_log::spawn_operation(true, move || cli.add_worktree(&path, &branch))
        .await
        .into_git_result()
}

#[tauri::command]
pub async fn create_worktree(
    state: tauri::State<'_, AppState>,
    path: String,
    branch: String,
    user_initiated: Option<bool>,
) -> Result<(), GitError> {
    let cli = get_cli(&state)?;
    crate::command_log::spawn_operation(user_initiated.unwrap_or(false), move || cli.create_worktree(&path, &branch))
        .await
        .into_git_result()
}

#[tauri::command]
pub async fn remove_worktree(
    state: tauri::State<'_, AppState>,
    path: String,
) -> Result<(), GitError> {
    let cli = get_cli(&state)?;
    crate::command_log::spawn_operation(true, move || cli.remove_worktree(&path))
        .await
        .into_git_result()
}

#[tauri::command]
pub async fn worktree_list(
    state: tauri::State<'_, AppState>,
) -> Result<Vec<WorktreeEntry>, GitError> {
    let cli = get_cli(&state)?;
    tauri::async_runtime::spawn_blocking(move || cli.worktree_list())
        .await
        .into_git_result()
}

#[tauri::command]
pub async fn reset_to(
    state: tauri::State<'_, AppState>,
    commit: String,
    mode: String,
) -> Result<(), GitError> {
    let cli = get_cli(&state)?;
    crate::command_log::spawn_operation(true, move || cli.reset_to(&commit, &mode))
        .await
        .into_git_result()
}

#[tauri::command]
pub async fn revert_commit(
    state: tauri::State<'_, AppState>,
    commit: String,
) -> Result<(), GitError> {
    let cli = get_cli(&state)?;
    crate::command_log::spawn_operation(true, move || cli.revert_commit(&commit))
        .await
        .into_git_result()
}

#[tauri::command]
pub async fn cherry_pick(
    state: tauri::State<'_, AppState>,
    commit: String,
) -> Result<(), GitError> {
    let cli = get_cli(&state)?;
    crate::command_log::spawn_operation(true, move || cli.cherry_pick(&commit))
        .await
        .into_git_result()
}

#[tauri::command]
pub async fn checkout_commit(
    state: tauri::State<'_, AppState>,
    commit: String,
) -> Result<(), GitError> {
    let cli = get_cli(&state)?;
    crate::command_log::spawn_operation(true, move || cli.checkout_commit(&commit))
        .await
        .into_git_result()
}

#[tauri::command]
pub async fn merge_preview(
    state: tauri::State<'_, AppState>,
    source: String,
    targets: Vec<String>,
) -> Result<Vec<MergePreview>, GitError> {
    let cli = get_cli(&state)?;
    tauri::async_runtime::spawn_blocking(move || cli.merge_preview(&source, &targets))
        .await
        .into_git_result()
}

#[tauri::command]
pub async fn fanout_merge(
    state: tauri::State<'_, AppState>,
    source: String,
    targets: Vec<String>,
    push: bool,
) -> Result<Vec<FanoutResult>, GitError> {
    let cli = get_cli(&state)?;
    crate::command_log::spawn_operation(true, move || cli.fanout_merge(&source, &targets, push))
        .await
        .into_git_result()
}

#[tauri::command]
pub async fn push_branches(
    state: tauri::State<'_, AppState>,
    branches: Vec<String>,
) -> Result<Vec<BranchPushResult>, GitError> {
    let cli = get_cli(&state)?;
    crate::command_log::spawn_operation(true, move || cli.push_branches(&branches))
        .await
        .into_git_result()
}

#[tauri::command]
pub async fn create_tag(
    state: tauri::State<'_, AppState>,
    name: String,
    target: Option<String>,
) -> Result<(), GitError> {
    let cli = get_cli(&state)?;
    crate::command_log::spawn_operation(true, move || cli.create_tag(&name, target.as_deref()))
        .await
        .into_git_result()
}

#[tauri::command]
pub async fn delete_tag(state: tauri::State<'_, AppState>, name: String) -> Result<(), GitError> {
    let cli = get_cli(&state)?;
    crate::command_log::spawn_operation(true, move || cli.delete_tag(&name))
        .await
        .into_git_result()
}

#[tauri::command]
pub async fn tags(state: tauri::State<'_, AppState>) -> Result<Vec<Tag>, GitError> {
    let cli = get_cli(&state)?;
    tauri::async_runtime::spawn_blocking(move || cli.tags())
        .await
        .into_git_result()
}

#[tauri::command]
pub async fn stashes(state: tauri::State<'_, AppState>) -> Result<Vec<Stash>, GitError> {
    let cli = get_cli(&state)?;
    tauri::async_runtime::spawn_blocking(move || cli.stashes())
        .await
        .into_git_result()
}

#[tauri::command]
pub async fn stash_create(
    state: tauri::State<'_, AppState>,
    message: Option<String>,
    include_untracked: bool,
    paths: Option<Vec<String>>,
) -> Result<(), GitError> {
    let cli = get_cli(&state)?;
    crate::command_log::spawn_operation(true, move || {
        cli.stash_create(message.as_deref(), include_untracked, paths.as_deref())
    })
    .await
    .into_git_result()
}

#[tauri::command]
pub async fn stash_apply(state: tauri::State<'_, AppState>, index: u32) -> Result<(), GitError> {
    let cli = get_cli(&state)?;
    crate::command_log::spawn_operation(true, move || cli.stash_apply(index))
        .await
        .into_git_result()
}

#[tauri::command]
pub async fn stash_pop(state: tauri::State<'_, AppState>, index: u32) -> Result<(), GitError> {
    let cli = get_cli(&state)?;
    crate::command_log::spawn_operation(true, move || cli.stash_pop(index))
        .await
        .into_git_result()
}

#[tauri::command]
pub async fn stash_drop(state: tauri::State<'_, AppState>, index: u32) -> Result<(), GitError> {
    let cli = get_cli(&state)?;
    crate::command_log::spawn_operation(true, move || cli.stash_drop(index))
        .await
        .into_git_result()
}

#[tauri::command]
pub async fn stash_clear(state: tauri::State<'_, AppState>) -> Result<(), GitError> {
    let cli = get_cli(&state)?;
    crate::command_log::spawn_operation(true, move || cli.stash_clear())
        .await
        .into_git_result()
}

#[tauri::command]
pub async fn commit_count(
    state: tauri::State<'_, AppState>,
    refs: Option<Vec<String>>,
) -> Result<u64, GitError> {
    let cli = get_cli(&state)?;
    tauri::async_runtime::spawn_blocking(move || cli.commit_count(refs.as_deref()))
        .await
        .into_git_result()
}

#[tauri::command]
pub async fn eol_info(
    state: tauri::State<'_, AppState>,
    paths: Option<Vec<String>>,
) -> Result<Vec<EolEntry>, GitError> {
    let cli = get_cli(&state)?;
    tauri::async_runtime::spawn_blocking(move || cli.eol_info(paths.as_deref()))
        .await
        .into_git_result()
}

#[tauri::command]
pub async fn renormalize(
    state: tauri::State<'_, AppState>,
    paths: Option<Vec<String>>,
) -> Result<(), GitError> {
    let cli = get_cli(&state)?;
    crate::command_log::spawn_operation(true, move || cli.renormalize(paths.as_deref()))
        .await
        .into_git_result()
}

#[tauri::command]
pub async fn write_file(
    state: tauri::State<'_, AppState>,
    path: String,
    content: String,
) -> Result<(), GitError> {
    let cli = get_cli(&state)?;
    tauri::async_runtime::spawn_blocking(move || cli.write_file(&path, &content))
        .await
        .into_git_result()
}

#[tauri::command]
pub async fn get_config(
    state: tauri::State<'_, AppState>,
    key: String,
    global: bool,
) -> Result<Option<String>, GitError> {
    let cli = get_cli(&state)?;
    tauri::async_runtime::spawn_blocking(move || cli.get_config(&key, global))
        .await
        .into_git_result()
}

#[tauri::command]
pub async fn set_config(
    state: tauri::State<'_, AppState>,
    key: String,
    value: String,
    global: bool,
) -> Result<(), GitError> {
    let cli = get_cli(&state)?;
    crate::command_log::spawn_operation(true, move || cli.set_config(&key, &value, global))
        .await
        .into_git_result()
}

/// git config のスコープ別ファイルを生テキストで読む（#2 設定編集）。
/// local は開いているリポジトリの `.git/config` を指すため、リポジトリが必須
/// （未オープンなら `not_open_error` をそのまま返す）。global/system はリポジトリに
/// 依存しない（`~/.gitconfig` 等）ため、未オープンでも `GitCli::new(".")` で代替する
/// （ssh_keys 等の既存パターンに倣う）。
#[tauri::command]
pub async fn read_config_file(
    state: tauri::State<'_, AppState>,
    scope: String,
) -> Result<ConfigFile, GitError> {
    let cli = match get_cli(&state) {
        Ok(cli) => cli,
        Err(e) => {
            if scope == "local" {
                return Err(e);
            }
            GitCli::new(".")
        }
    };
    tauri::async_runtime::spawn_blocking(move || cli.read_config_file(&scope))
        .await
        .into_git_result()
}

/// git config のスコープ別ファイルを生テキストで書く（#2 設定編集）。
/// local は要リポジトリ、global/system はリポジトリ非依存（read_config_file と同じ方針）。
#[tauri::command]
pub async fn write_config_file(
    state: tauri::State<'_, AppState>,
    scope: String,
    content: String,
) -> Result<(), GitError> {
    let cli = match get_cli(&state) {
        Ok(cli) => cli,
        Err(e) => {
            if scope == "local" {
                return Err(e);
            }
            GitCli::new(".")
        }
    };
    tauri::async_runtime::spawn_blocking(move || cli.write_config_file(&scope, &content))
        .await
        .into_git_result()
}

/// git config の有効値ビュー（キー×scope＋勝ち値、#2）。要リポジトリ
/// （local を含めて集約するため。未オープンなら not_open_error）。
#[tauri::command]
pub async fn config_entries(
    state: tauri::State<'_, AppState>,
) -> Result<Vec<ConfigEntry>, GitError> {
    let cli = get_cli(&state)?;
    tauri::async_runtime::spawn_blocking(move || cli.config_entries())
        .await
        .into_git_result()
}

#[tauri::command]
pub async fn remotes(state: tauri::State<'_, AppState>) -> Result<Vec<Remote>, GitError> {
    let cli = get_cli(&state)?;
    tauri::async_runtime::spawn_blocking(move || cli.remotes())
        .await
        .into_git_result()
}

#[tauri::command]
pub async fn add_remote(
    state: tauri::State<'_, AppState>,
    name: String,
    url: String,
) -> Result<(), GitError> {
    let cli = get_cli(&state)?;
    crate::command_log::spawn_operation(true, move || cli.add_remote(&name, &url))
        .await
        .into_git_result()
}

#[tauri::command]
pub async fn remove_remote(
    state: tauri::State<'_, AppState>,
    name: String,
) -> Result<(), GitError> {
    let cli = get_cli(&state)?;
    crate::command_log::spawn_operation(true, move || cli.remove_remote(&name))
        .await
        .into_git_result()
}

#[tauri::command]
pub async fn set_remote_url(
    state: tauri::State<'_, AppState>,
    name: String,
    url: String,
) -> Result<(), GitError> {
    let cli = get_cli(&state)?;
    crate::command_log::spawn_operation(true, move || cli.set_remote_url(&name, &url))
        .await
        .into_git_result()
}

#[tauri::command]
pub async fn add_known_host(
    _state: tauri::State<'_, AppState>,
    host: String,
) -> Result<(), GitError> {
    // known_hosts は ~/.ssh 配下のみを操作する。Repo が未選択でも SSH 設定を
    // 済ませられるよう、リポジトリに依存する get_cli は使わない。
    tauri::async_runtime::spawn_blocking(move || GitCli::new(".").add_known_host(&host))
        .await
        .into_git_result()
}

/// `~/.ssh` の公開鍵一覧。リポジトリが開かれていなくても動作する
/// （`ssh_keys` の実装は `repo_path` を参照しないため、ダミーパスで `GitCli` を作る）。
#[tauri::command]
pub async fn ssh_keys(_state: tauri::State<'_, AppState>) -> Result<Vec<SshKey>, GitError> {
    tauri::async_runtime::spawn_blocking(move || GitCli::new(".").ssh_keys())
        .await
        .into_git_result()
}

/// SSH 鍵を生成する。リポジトリ非依存（`~/.ssh` にのみ触れる）ため `get_cli` は使わない。
#[tauri::command]
pub async fn ssh_keygen(
    _state: tauri::State<'_, AppState>,
    name: String,
    key_type: String,
    comment: Option<String>,
    passphrase: Option<String>,
    bits: Option<u32>,
) -> Result<(), GitError> {
    tauri::async_runtime::spawn_blocking(move || {
        GitCli::new(".").ssh_keygen(
            &name,
            &key_type,
            comment.as_deref(),
            passphrase.as_deref(),
            bits,
        )
    })
    .await
    .into_git_result()
}

/// `~/.ssh/config` を読む。リポジトリ非依存のため `get_cli` は使わない。
#[tauri::command]
pub async fn read_ssh_config(_state: tauri::State<'_, AppState>) -> Result<String, GitError> {
    tauri::async_runtime::spawn_blocking(move || GitCli::new(".").read_ssh_config())
        .await
        .into_git_result()
}

/// `~/.ssh/config` を書き込む（全文上書き）。リポジトリ非依存のため `get_cli` は使わない。
#[tauri::command]
pub async fn write_ssh_config(
    _state: tauri::State<'_, AppState>,
    content: String,
) -> Result<(), GitError> {
    tauri::async_runtime::spawn_blocking(move || GitCli::new(".").write_ssh_config(&content))
        .await
        .into_git_result()
}

/// `~/.ssh/known_hosts` の登録済みホスト名一覧。リポジトリ非依存のため `get_cli` は使わない。
#[tauri::command]
pub async fn known_hosts_list(_state: tauri::State<'_, AppState>) -> Result<Vec<String>, GitError> {
    tauri::async_runtime::spawn_blocking(move || GitCli::new(".").known_hosts_list())
        .await
        .into_git_result()
}

/// git config に残る壊れた外部 diff/textconv ドライバ設定（§17 UX）。空 = 全部健全。
#[tauri::command]
pub async fn broken_diff_drivers(
    state: tauri::State<'_, AppState>,
) -> Result<Vec<BrokenDiffDriver>, GitError> {
    let cli = get_cli(&state)?;
    tauri::async_runtime::spawn_blocking(move || cli.broken_diff_drivers())
        .await
        .into_git_result()
}

/// コマンド監査ログの直近履歴を新しい順で返す。**アクティブなリポジトリのエントリのみ**に絞る
/// （リポジトリを開いていなければ全件）。切替時にフロントが repoPath 込みで再取得する。
#[tauri::command]
pub async fn command_history(
    state: tauri::State<'_, AppState>,
    limit: Option<usize>,
) -> Result<Vec<CommandLogEntry>, GitError> {
    let n = limit.unwrap_or(200);
    // 開いている repo のパス（無ければ None → 全件）。
    let repo = state
        .git
        .lock()
        .unwrap()
        .as_ref()
        .map(|c| c.repo_path.display().to_string());
    let entries = tauri::async_runtime::spawn_blocking(move || {
        crate::command_log::read_history(n, repo.as_deref())
    })
    .await
    .expect("command_log task panicked");
    Ok(entries)
}

/// 画面操作の足跡（breadcrumb）を監査ログに1行追記する。
///
/// webview がクラッシュすると（Windows の `STATUS_BREAKPOINT` 等）フロントに溜めた
/// 情報は全部消えるため、「クラッシュ直前に何をしていたか」を残す唯一の手段が
/// この即時 append。git 実行と同じファイル・同じ時系列に入る。
///
/// `detail` にファイル内容や認証情報を入れてはならない（パス・操作名程度に留める）。
#[tauri::command]
pub async fn log_ui_event(
    state: tauri::State<'_, AppState>,
    action: String,
    detail: Option<String>,
) -> Result<(), GitError> {
    let repo = state
        .git
        .lock()
        .unwrap()
        .as_ref()
        .map(|c| c.repo_path.display().to_string());
    tauri::async_runtime::spawn_blocking(move || {
        crate::command_log::record_ui("ui", &action, detail.as_deref(), repo.as_deref());
    })
    .await
    .expect("command_log task panicked");
    Ok(())
}

/// 前回のセッションが正常終了マーカーを残さずに終わっていたか（＝クラッシュ疑い）。
/// 起動直後にフロントから1回呼び、true ならログを見に行ける案内を出す。
#[tauri::command]
pub fn previous_session_crashed(state: tauri::State<'_, AppState>) -> bool {
    state.previous_session_crashed
}

/// 監査ログファイルの絶対パス（未設定なら None）。「ログを見る」導線用。
#[tauri::command]
pub fn command_log_path() -> Option<String> {
    crate::command_log::log_path().map(|p| p.display().to_string())
}

/// 正常終了マーカーを書く。フロントの `beforeunload` 相当から呼ぶ。
#[tauri::command]
pub fn mark_clean_shutdown() {
    crate::command_log::end_session();
}

/// 監査ログの末尾をテキストで返す（アプリ内の Monaco で開いて読む用）。
/// 既定 512KB。落ちる直前を見たいので末尾だけ返す。
#[tauri::command]
pub async fn command_log_tail(max_bytes: Option<usize>) -> Result<String, GitError> {
    let n = max_bytes.unwrap_or(512 * 1024);
    let text = tauri::async_runtime::spawn_blocking(move || crate::command_log::read_tail(n))
        .await
        .expect("command_log task panicked");
    Ok(text)
}

#[tauri::command]
pub async fn merge_in_progress(state: tauri::State<'_, AppState>) -> Result<bool, GitError> {
    let cli = get_cli(&state)?;
    tauri::async_runtime::spawn_blocking(move || cli.merge_in_progress())
        .await
        .into_git_result()
}

#[tauri::command]
pub async fn merge_abort(state: tauri::State<'_, AppState>) -> Result<(), GitError> {
    let cli = get_cli(&state)?;
    crate::command_log::spawn_operation(true, move || cli.merge_abort())
        .await
        .into_git_result()
}

/// 「プログラムで開く」の失敗を、生メッセージを隠さず `raw` に載せた `GitError` にする。
/// git 由来ではないので `kind` は該当区分の無い `Unknown`。`message` は日本語のユーザー向け
/// 一文にとどめ、OS/プラグインの生文言は `raw` に入れて既存のエラー UX（詳細表示）で
/// 見せる（未分類エラーは生の文言を隠さない、という方針に合わせる）。
fn open_with_error(raw: impl std::fmt::Display) -> GitError {
    GitError {
        kind: GitErrorKind::Unknown,
        message: "ファイルを開けませんでした。".into(),
        raw: Some(raw.to_string()),
        actions: vec![],
    }
}

/// 指定 URL への軽量な到達性プローブ（「ブラウザで開く」のホストマッピング自動登録用）。
///
/// クローン直後に remote から推測した web URL が実在するかを確かめる用途。GET を投げ、短い
/// タイムアウト(3 秒)内に HTTP ステータス < 400 が返れば到達可能(`true`)とみなす。リダイレクト先には自動で再送しない。
///
/// ⚠プローブはあくまで best-effort。ネットワーク失敗・タイムアウト・4xx/5xx・不正 URL はすべて
/// 「到達不可(`false`)」に丸め、このコマンド自体は決してエラーを返さない（呼び出し側の
/// クローン完了処理をプローブ失敗で巻き込まないため）。
#[tauri::command]
pub async fn probe_url(url: String) -> Result<bool, GitError> {
    // reqwest の blocking クライアントは tokio ランタイム上で直接生成できないため、
    // git コマンドと同じく spawn_blocking のブロッキングスレッドに載せる。
    let reachable = tauri::async_runtime::spawn_blocking(move || probe_url_blocking(&url))
        .await
        .unwrap_or(false);
    Ok(reachable)
}

/// `probe_url` の実処理（ブロッキング）。失敗はすべて `false` に丸める。
fn probe_url_blocking(url: &str) -> bool {
    let Ok(url) = reqwest::Url::parse(url) else { return false };
    if !matches!(url.scheme(), "http" | "https") || !url.username().is_empty() || url.password().is_some() {
        return false;
    }
    let client = match reqwest::blocking::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(3))
        .build()
    {
        Ok(c) => c,
        Err(_) => return false,
    };
    // 本文は読まない（ヘッダ到達だけで十分）。HEAD を弾くサーバもあるので GET を使う。
    match client.get(url).send() {
        Ok(resp) => resp.status().as_u16() < 400,
        Err(_) => false,
    }
}

/// 作業ツリーのファイルをアプリケーションで開く（ファイル行の右クリック「プログラムで開く」）。
///
/// - `app = None` → OS 既定のハンドラで開く。「エクスプローラーで表示」/「ブラウザで開く」と
///   同じ `tauri-plugin-opener` に委譲し、アプリ内での OS 起動経路を統一する。
/// - `app = Some(exe)` → その実行ファイルを起動し、開くファイルのパスを第 1 引数として渡す。
///   Windows でもシェル（`cmd /c` 等）を経由せず `std::process::Command` で直接プロセスを
///   起動するので、パス中の空白や記号によるクオート/インジェクションの心配がない。存在しない
///   実行ファイルや起動失敗は生の OS エラーを `raw` に載せて返し、実挙動のメッセージを見せる。
///
/// `path` はディスク上の絶対パス（作業ツリーの実ファイル）である前提。リポジトリ相対パスの
/// ルート結合はフロント側（呼び出し元）で済ませておくこと（他コマンドと同じ流儀）。
#[tauri::command]
pub async fn open_path_with(
    app_handle: tauri::AppHandle,
    path: String,
    app: Option<String>,
) -> Result<(), GitError> {
    use tauri_plugin_opener::OpenerExt;

    match app {
        // 既定ハンドラ: opener プラグインへ委譲（reveal / open_url と同じ経路）。
        None => app_handle
            .opener()
            .open_path(path, None::<&str>)
            .map_err(open_with_error),
        // 指定アプリ: シェルを介さず直接プロセス起動する。引数はパス 1 つだけを渡すので
        // クオート処理は不要（OS が argv をそのまま受け取る）。spawn は待たずに返る。
        Some(exe) => std::process::Command::new(&exe)
            .arg(&path)
            .spawn()
            .map(|_| ())
            .map_err(open_with_error),
    }
}
