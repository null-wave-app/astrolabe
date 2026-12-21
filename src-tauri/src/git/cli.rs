//! `git` バイナリを子プロセスで叩く `GitService` の実装（libgit2 は使わない）。
#![allow(dead_code)]

use base64::Engine as _;
use std::collections::HashSet;
use std::hash::{Hash, Hasher};
use std::io::Read as _;
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::domain::*;
use crate::local_files::LocalFiles;

use super::error::{io_error, translate};
use super::exec::{
    run_git, run_git_cancelable, run_git_no_cwd, run_git_stdin, stream_git_to_file,
    stream_git_to_file_cancelable, GitOutput,
};
use super::parse::{
    parse_branches, parse_diff, parse_diff_summaries, parse_eol, parse_log, parse_stashes,
    parse_status, parse_tags, FOR_EACH_REF_FORMAT, LOG_FORMAT, STASH_FORMAT, TAG_FORMAT,
};
use super::*;

fn local_read_error(error: std::io::Error) -> GitError {
    GitError {
        kind: GitErrorKind::Unknown,
        message: "ファイルまたはフォルダを読み込めませんでした。".into(),
        raw: Some(error.to_string()),
        actions: vec![],
    }
}

/// バイナリ判定のためのサンプリング長。
const BINARY_SNIFF_LEN: usize = 8000;
/// これを超えるファイル内容は取得をスキップし `omitted=true` を返す（§14）。
const FILE_CONTENT_OMIT_THRESHOLD: usize = 2_000_000;
/// 「バイナリ扱い/サイズ上限で省略されたファイルを、それでもテキストとして開く」ときの上限。
/// これを超えるものは明示的な要求でも開かない（Monaco に巨大モデルを渡すと webview が
/// 不安定になるため）。2MB の自動上限とは別枠の、ユーザーが承知の上で踏み込める線。
const FORCE_TEXT_MAX_BYTES: usize = 10 * 1024 * 1024;
/// ファイル内容検索（Ctrl+Shift+F）で返す最大ヒット数（全体）。
const GREP_MAX_RESULTS: usize = 2000;
/// 同じく 1 ファイルあたりの最大ヒット数（1ファイルで結果が埋まるのを防ぐ）。
const GREP_MAX_PER_FILE: usize = 50;
/// ヒット行の最大保持文字数（極端に長い1行でペイロードが膨らむのを防ぐ）。
const GREP_LINE_CAP: usize = 400;
/// 空の木（親を持たないコミットの diff 用）。
const EMPTY_TREE: &str = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

/// Windows でコンソール窓（透明の窓）が一瞬点滅するのを抑止するフラグ。
/// git 子プロセスは exec.rs 側で同じ値を適用済みだが、ここで直接叩く非 git の
/// 子プロセス（ssh-keygen / ssh-keyscan）にも同様に適用する必要がある。
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// 非 git の子プロセス（ssh-keygen / ssh-keyscan）に、Windows のコンソール窓抑止
/// フラグを適用する。SSH 設定を開いた際に透明な窓が点滅するのを防ぐ。
/// Windows 以外では何もしない。
fn apply_no_window(cmd: &mut std::process::Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    #[cfg(not(windows))]
    {
        let _ = cmd;
    }
}

/// worktree の path 一致判定（is_current）用にパスを正規化する。
/// canonicalize でシンボリックリンクや `.`/`..`、Windows の短縮名を吸収する
/// （存在しない等で失敗したら元のパスにフォールバック）。その上でセパレータを
/// `/` に揃え、末尾スラッシュを落とす。Windows は大小を区別しないため小文字化する。
fn normalize_path_for_compare(p: &Path) -> String {
    let canon = std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
    let s = canon.to_string_lossy().replace('\\', "/");
    let s = s.trim_end_matches('/').to_string();
    #[cfg(windows)]
    let s = s.to_lowercase();
    s
}

/// 1リポジトリを表す `GitService` の具象実装。
pub struct GitCli {
    pub repo_path: PathBuf,
}

impl GitCli {
    pub fn new(repo_path: impl Into<PathBuf>) -> Self {
        Self {
            repo_path: repo_path.into(),
        }
    }

    fn run(&self, args: &[&str]) -> GitResult<GitOutput> {
        let out = run_git(&self.repo_path, args).map_err(io_error)?;
        if out.success {
            Ok(out)
        } else {
            Err(translate(args, &out.stdout_string(), &out.stderr))
        }
    }

    /// パスをコマンドラインへ展開せず、NUL 区切りの pathspec として標準入力で渡す。
    /// Windows はプロセス起動時に約 32KiB のコマンドライン長上限があるため、数百件以上の
    /// restore / clean / checkout でも起動前に失敗しないよう、全ての複数パス操作で使う。
    fn run_with_pathspecs(&self, command_args: &[&str], paths: &[String]) -> GitResult<()> {
        if paths.is_empty() {
            return Ok(());
        }

        let mut stdin_data = String::new();
        for path in paths {
            stdin_data.push_str(&normalize_path(path));
            stdin_data.push('\0');
        }
        let mut args = command_args.to_vec();
        args.push("--pathspec-from-file=-");
        args.push("--pathspec-file-nul");
        let out = run_git_stdin(&self.repo_path, &args, &stdin_data).map_err(io_error)?;
        if out.success {
            Ok(())
        } else {
            Err(translate(&args, &out.stdout_string(), &out.stderr))
        }
    }

    /// `git clean` は Git for Windows では `--pathspec-from-file` を受け付けない。
    /// そのため Windows のプロセス起動上限より十分短い 24,000 UTF-16 code units ごとに
    /// 分けて実行する。対象はすべて明示したパスのままで、親ディレクトリへ丸めない。
    fn clean_in_pathspec_batches(&self, paths: &[String]) -> GitResult<()> {
        const MAX_ARG_UTF16: usize = 24_000;
        let mut batch: Vec<String> = Vec::new();
        let mut batch_len = "git clean -f -d --".encode_utf16().count();

        let run_batch = |batch: &[String]| -> GitResult<()> {
            if batch.is_empty() {
                return Ok(());
            }
            let mut args: Vec<&str> = vec!["clean", "-f", "-d", "--"];
            args.extend(batch.iter().map(String::as_str));
            self.run(&args)?;
            Ok(())
        };

        for path in paths {
            let path = normalize_path(path);
            let path_len = path.encode_utf16().count() + 1;
            if !batch.is_empty() && batch_len + path_len > MAX_ARG_UTF16 {
                run_batch(&batch)?;
                batch.clear();
                batch_len = "git clean -f -d --".encode_utf16().count();
            }
            batch_len += path_len;
            batch.push(path);
        }
        run_batch(&batch)
    }

    fn text(&self, args: &[&str]) -> GitResult<String> {
        Ok(self.run(args)?.stdout_string())
    }

    fn output_read_job(&self, args: &[&str], cancel: Option<&AtomicBool>) -> GitResult<GitOutput> {
        let result = match cancel {
            Some(token) => run_git_cancelable(&self.repo_path, args, token),
            None => run_git(&self.repo_path, args),
        };
        result.map_err(|error| {
            if error.kind() == std::io::ErrorKind::Interrupted {
                GitError {
                    kind: GitErrorKind::Canceled,
                    message: "操作をキャンセルしました。".into(),
                    raw: None,
                    actions: vec![],
                }
            } else {
                io_error(error)
            }
        })
    }

    fn run_read_job(&self, args: &[&str], cancel: Option<&AtomicBool>) -> GitResult<GitOutput> {
        let out = self.output_read_job(args, cancel)?;
        if out.success {
            Ok(out)
        } else {
            Err(translate(args, &out.stdout_string(), &out.stderr))
        }
    }

    fn text_read_job(&self, args: &[&str], cancel: Option<&AtomicBool>) -> GitResult<String> {
        Ok(self.run_read_job(args, cancel)?.stdout_string())
    }

    /// git config のスコープ別ファイルの絶対パスを解決する（#2）。
    ///
    /// まず `git config --<scope> --list --show-origin -z` を試す（実際にファイルが
    /// 存在する場合の最も確実な方法：origin 行の先頭トークン `file:<path>` を取る）。
    /// ただしこのサブコマンドは対象スコープのファイルが存在しないと git 2.36 時点で
    /// `--list` 単体と違い exit 128 の fatal になる（動作確認済み）ため、失敗時は
    /// スコープごとの既知の既定パスにフォールバックする：
    ///   - local:  `git rev-parse --git-dir` を repo_path 基準で解決し `config` を付与
    ///   - global: `GIT_CONFIG_GLOBAL` があればそれ、無ければ `$HOME/.gitconfig`
    ///             （Windows は `USERPROFILE` を先に見る）
    ///   - system: 既定パスを断定する簡便な手段が無いため不明として None（呼び出し元は
    ///             path="" の空編集可能フォームとして扱う）
    fn resolve_config_path(&self, scope: &str) -> GitResult<Option<PathBuf>> {
        let scope_flag = match scope {
            "local" => "--local",
            "global" => "--global",
            "system" => "--system",
            _ => "--local",
        };

        if let Ok(out) = run_git(
            &self.repo_path,
            &["config", scope_flag, "--list", "--show-origin", "-z"],
        ) {
            if out.success {
                if let Some(origin_path) = parse_first_config_origin(&out.stdout) {
                    let p = Path::new(&origin_path);
                    let resolved = if p.is_absolute() {
                        p.to_path_buf()
                    } else {
                        self.repo_path.join(p)
                    };
                    return Ok(Some(resolved));
                }
                // 成功はしたが --show-origin の1行も無い（空ファイル等の稀なケース）。
                // フォールバックの既定パスへ進む。
            }
        }

        match scope {
            "local" => {
                let out =
                    run_git(&self.repo_path, &["rev-parse", "--git-dir"]).map_err(io_error)?;
                if !out.success {
                    return Ok(None);
                }
                let git_dir_str = out.stdout_string().trim().to_string();
                if git_dir_str.is_empty() {
                    return Ok(None);
                }
                let git_dir = Path::new(&git_dir_str);
                let resolved = if git_dir.is_absolute() {
                    git_dir.to_path_buf()
                } else {
                    self.repo_path.join(git_dir)
                };
                Ok(Some(resolved.join("config")))
            }
            "global" => Ok(Some(global_config_default_path())),
            _ => Ok(None),
        }
    }

    /// `git show <spec>` の stdout を返す。指定 ref にそのパスが存在しない場合
    /// （分岐点比較で base(merge-base) に無いファイル、追加/削除の片側など）は
    /// エラーにせず空バイト列を返す（＝全行 add/del として差分表示させる）。
    /// それ以外の失敗は通常どおりエラーとして伝播する。
    fn show_bytes_or_empty(&self, spec: &str) -> GitResult<Vec<u8>> {
        match self.run(&["show", spec]) {
            Ok(out) => Ok(out.stdout),
            Err(e) => {
                let raw = e.raw.as_deref().unwrap_or("");
                if raw.contains("does not exist in") || raw.contains("exists on disk, but not in") {
                    Ok(Vec::new())
                } else {
                    Err(e)
                }
            }
        }
    }

    /// Local files have no Git object name.
    fn blob_spec(path: &str, reference: &ContentRef) -> Option<String> {
        let path = normalize_path(path);
        Some(match reference {
            ContentRef::Index => format!(":{path}"),
            ContentRef::Commit { id } => format!("{id}:{path}"),
            ContentRef::Stage { stage } => format!(":{stage}:{path}"),
            ContentRef::Workdir => return None,
                })
            }

    fn spreadsheet_zip_path(
        &self,
        path: &str,
        r#ref: &ContentRef,
        cancel: Option<&AtomicBool>,
    ) -> GitResult<PathBuf> {
        check_cancel(cancel)?;
        let archive_size = self.content_size(path, r#ref)?;
        if archive_size > XLSX_MAX_ARCHIVE_BYTES {
            return Err(GitError {
                kind: GitErrorKind::Unknown,
                message: "Excelファイルが安全上限を超えているため開けません。".into(),
                raw: Some(format!("archive size: {archive_size} bytes")),
                actions: vec![],
            });
        }
        let Some(spec) = Self::blob_spec(path, r#ref) else {
            return LocalFiles(&self.repo_path)
                .resolve(path)
                .map_err(local_read_error);
        };

        let mut hasher = std::collections::hash_map::DefaultHasher::new();
        self.repo_path.hash(&mut hasher);
        let cache_identity = self
            .text(&["rev-parse", &spec])
            .unwrap_or_else(|_| spec.clone());
        cache_identity.trim().hash(&mut hasher);
        let key = hasher.finish();
        let cache_dir = std::env::temp_dir()
            .join("astrolabe")
            .join("spreadsheet-zips");
        std::fs::create_dir_all(&cache_dir).map_err(io_error)?;
        prune_spreadsheet_cache(
            &cache_dir,
            XLSX_CACHE_MAX_BYTES.saturating_sub(archive_size),
        );
        let destination = cache_dir.join(format!("{key:016x}.zip"));
        if destination.is_file() {
            return Ok(destination);
        }

        let temporary = cache_dir.join(format!("{key:016x}-{}.tmp", std::process::id()));
        let streamed = match cancel {
            Some(cancel) => {
                stream_git_to_file_cancelable(&self.repo_path, &["show", &spec], &temporary, cancel)
            }
            None => stream_git_to_file(&self.repo_path, &["show", &spec], &temporary),
        };
        let output = match streamed {
            Ok(output) => output,
            Err(error) => {
                let _ = std::fs::remove_file(&temporary);
                if error.kind() == std::io::ErrorKind::Interrupted {
                    return Err(cancelled_error());
                }
                return Err(io_error(error));
            }
        };
        if !output.success {
            let _ = std::fs::remove_file(&temporary);
            return Err(translate(&["show", &spec], "", &output.stderr));
        }
        if let Err(err) = std::fs::rename(&temporary, &destination) {
            if !destination.is_file() {
                let _ = std::fs::remove_file(&temporary);
                return Err(io_error(err));
            }
            let _ = std::fs::remove_file(&temporary);
        }
        Ok(destination)
    }

    fn diff_commit(
        &self,
        id: &str,
        spec: &DiffSpec,
        cancel: Option<&AtomicBool>,
    ) -> GitResult<Vec<FileDiff>> {
        let base_args = diff_base_args(&spec.options);

        let mut try_args = base_args.clone();
        try_args.push(format!("{id}^"));
        try_args.push(id.to_string());
        push_path_filter(&mut try_args, &spec.path);
        let arg_refs: Vec<&str> = try_args.iter().map(|s| s.as_str()).collect();

        match self.text_read_job(&arg_refs, cancel) {
            Ok(text) => Ok(parse_diff(&text)),
            Err(error) if matches!(error.kind, GitErrorKind::Canceled) => Err(error),
            Err(_) => {
                // 親を持たないルートコミット: 空の木と比較する
                let mut fallback = base_args;
                fallback.push(EMPTY_TREE.to_string());
                fallback.push(id.to_string());
                push_path_filter(&mut fallback, &spec.path);
                let refs2: Vec<&str> = fallback.iter().map(|s| s.as_str()).collect();
                let text = self.text_read_job(&refs2, cancel)?;
                Ok(parse_diff(&text))
            }
        }
    }

    // ── fan-out 逆マージ用ヘルパ ─────────────────────────────

    /// `git merge-base --is-ancestor <maybe_ancestor> <maybe_descendant>`。
    /// 「祖先である」なら true。非ゼロ終了（祖先でない／無効な参照）はすべて false
    /// として扱う（`get_config` と同様、ここでは軽度なチェックとして緩く扱う）。
    fn diff_commit_files(
        &self,
        id: &str,
        spec: &DiffSpec,
        cancel: Option<&AtomicBool>,
    ) -> GitResult<Vec<FileDiffSummary>> {
        let base_args = diff_summary_base_args(&spec.options);
        let mut args = base_args.clone();
        args.push(format!("{id}^"));
        args.push(id.to_string());
        push_path_filter(&mut args, &spec.path);
        let refs: Vec<&str> = args.iter().map(|s| s.as_str()).collect();
        match self.text_read_job(&refs, cancel) {
            Ok(text) => Ok(parse_diff_summaries(&text)),
            Err(error) if matches!(error.kind, GitErrorKind::Canceled) => Err(error),
            Err(_) => {
                let mut fallback = base_args;
                fallback.push(EMPTY_TREE.to_string());
                fallback.push(id.to_string());
                push_path_filter(&mut fallback, &spec.path);
                let refs: Vec<&str> = fallback.iter().map(|s| s.as_str()).collect();
                Ok(parse_diff_summaries(&self.text_read_job(&refs, cancel)?))
            }
        }
    }

    fn content_size(&self, path: &str, r#ref: &ContentRef) -> GitResult<u64> {
        let Some(spec) = Self::blob_spec(path, r#ref) else {
            return LocalFiles(&self.repo_path)
                .size(path)
                .map_err(local_read_error);
        };
        if self.repo_path.join(path).is_dir() {
            return Ok(0);
        }
        self.blob_size(&spec, r#ref)
        }

    fn blob_size(&self, spec: &str, r#ref: &ContentRef) -> GitResult<u64> {
        // 比較対象側で削除されたファイルは、その ref に blob が存在しない。
        // これは通常の差分状態であり、UI 全体を「差分取得失敗」にしないため 0 B として扱う。
        let size = match self.text(&["cat-file", "-s", spec]) {
            Ok(size) => size,
            Err(_error) if matches!(r#ref, ContentRef::Commit { .. }) => return Ok(0),
            Err(error) => return Err(error),
        };
        size.trim().parse::<u64>().map_err(|error| GitError {
            kind: GitErrorKind::Unknown,
            message: "ファイルサイズを取得できませんでした。".into(),
            raw: Some(error.to_string()),
            actions: vec![],
        })
    }

    /// 内容を読む前にサイズを確認し、上限を超える場合は `None` を返す。
    /// Workdir は `take` 付きで読むため、metadata 確認後にファイルが増えても全読込しない。
    fn content_bytes_limited(
        &self,
        path: &str,
        r#ref: &ContentRef,
        max_bytes: usize,
    ) -> GitResult<Option<Vec<u8>>> {
        // 埋め込みリポジトリや submodule は全ての版で空の内容として扱う。
        if self.repo_path.join(path).is_dir() {
            return Ok(Some(Vec::new()));
        }

        let Some(spec) = Self::blob_spec(path, r#ref) else {
            return LocalFiles(&self.repo_path)
                .read_limited(path, max_bytes)
                .map_err(local_read_error);
        };

        if self.blob_size(&spec, r#ref)? > max_bytes as u64 {
            return Ok(None);
        }
        let bytes = self.show_bytes_or_empty(&spec)?;
        Ok((bytes.len() <= max_bytes).then_some(bytes))
    }

    /// Read a PSD from the worktree or an immutable Git blob for preview.
    pub fn file_psd_bytes(&self, path: &str, reference: &ContentRef) -> GitResult<Vec<u8>> {
        // The frontend validates canvas size, total layer pixels and decoding memory.
        // This separate ceiling bounds the raw file transfer for either PSD display mode.
        const MAX_BYTES: usize = 128 * 1024 * 1024;
        let invalid_path = || GitError {
            kind: GitErrorKind::Unknown,
            message: "リポジトリ内の PSD ファイルを指定してください。".into(),
            raw: None,
            actions: vec![],
        };
        let too_large = || GitError {
            kind: GitErrorKind::Unknown,
            message: format!(
                "PSD プレビューのファイルサイズ上限は {} MiB です。",
                MAX_BYTES / (1024 * 1024)
            ),
            raw: None,
            actions: vec![],
        };
        let relative = Path::new(path);
        if !relative
            .components()
            .all(|part| matches!(part, std::path::Component::Normal(_)))
            || !relative
                .extension()
                .and_then(|ext| ext.to_str())
                .is_some_and(|ext| ext.eq_ignore_ascii_case("psd"))
        {
            return Err(invalid_path());
        }

        let Some(spec) = Self::blob_spec(path, reference) else {
            return LocalFiles(&self.repo_path)
                .read_limited(path, MAX_BYTES)
                .map_err(local_read_error)?
                .ok_or_else(too_large);
        };

        // Resolve once so a moving branch or index cannot change the blob after the size check.
        let object = self.text(&["rev-parse", "--verify", "--end-of-options", &spec])?;
        let oid = object.trim();
        if !matches!(oid.len(), 40 | 64) || !oid.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            return Err(invalid_path());
        }
        let size = self.text(&["cat-file", "-s", oid])?;
        let size = size.trim().parse::<u64>().map_err(|_| invalid_path())?;
        if size > MAX_BYTES as u64 {
            return Err(too_large());
        }
        if self.text(&["cat-file", "-t", oid])?.trim() != "blob" {
            return Err(invalid_path());
        }
        Ok(self.run(&["cat-file", "blob", oid])?.stdout)
    }

    /// Read arbitrary file bytes for a trusted caller, with the same ref handling as the
    /// regular file-content commands.  The caller owns the user-facing size policy; this
    /// method only returns bytes when both the Git object size and the final read fit within
    /// `max_bytes`.
    pub fn file_bytes_limited(
        &self,
        path: &str,
        reference: &ContentRef,
        max_bytes: usize,
    ) -> GitResult<Vec<u8>> {
        self.content_bytes_limited(path, reference, max_bytes)?
            .ok_or_else(|| GitError {
                kind: GitErrorKind::Unknown,
                message: "ファイルが安全上限を超えているため開けません。".into(),
                raw: Some(format!("file exceeds {max_bytes} bytes")),
                actions: vec![],
            })
    }

    pub fn diff_cancelable(
        &self,
        spec: &DiffSpec,
        cancel: &AtomicBool,
    ) -> GitResult<Vec<FileDiff>> {
        self.diff_impl(spec, Some(cancel))
    }

    fn diff_impl(&self, spec: &DiffSpec, cancel: Option<&AtomicBool>) -> GitResult<Vec<FileDiff>> {
        if let DiffSource::Commit { id } = &spec.source {
            return self.diff_commit(id, spec, cancel);
        }
        let mut args = diff_base_args(&spec.options);
        match &spec.source {
            DiffSource::Workdir { staged } => {
                if *staged {
                    args.push("--cached".into());
                }
            }
            DiffSource::Range {
                from,
                to,
                merge_base,
            } => {
                if *merge_base {
                    args.push(format!("{from}...{to}"));
                } else {
                    args.push(from.clone());
                    args.push(to.clone());
                }
            }
            DiffSource::Commit { .. } => unreachable!(),
        }
        push_path_filter(&mut args, &spec.path);
        let refs: Vec<&str> = args.iter().map(String::as_str).collect();
        Ok(parse_diff(&self.text_read_job(&refs, cancel)?))
    }

    pub fn diff_files_cancelable(
        &self,
        spec: &DiffSpec,
        cancel: &AtomicBool,
    ) -> GitResult<Vec<FileDiffSummary>> {
        self.diff_files_impl(spec, Some(cancel))
    }

    fn diff_files_impl(
        &self,
        spec: &DiffSpec,
        cancel: Option<&AtomicBool>,
    ) -> GitResult<Vec<FileDiffSummary>> {
        if let DiffSource::Commit { id } = &spec.source {
            return self.diff_commit_files(id, spec, cancel);
        }
        let mut args = diff_summary_base_args(&spec.options);
        match &spec.source {
            DiffSource::Workdir { staged } => {
                if *staged {
                    args.push("--cached".into());
                }
            }
            DiffSource::Range {
                from,
                to,
                merge_base,
            } => {
                if *merge_base {
                    args.push(format!("{from}...{to}"));
                } else {
                    args.push(from.clone());
                    args.push(to.clone());
                }
            }
            DiffSource::Commit { .. } => unreachable!(),
        }
        push_path_filter(&mut args, &spec.path);
        let refs: Vec<&str> = args.iter().map(String::as_str).collect();
        Ok(parse_diff_summaries(&self.text_read_job(&refs, cancel)?))
    }

    pub fn grep_cancelable(&self, query: &GrepQuery, cancel: &AtomicBool) -> GitResult<GrepResult> {
        self.grep_impl(query, Some(cancel))
    }

    fn grep_impl(&self, query: &GrepQuery, cancel: Option<&AtomicBool>) -> GitResult<GrepResult> {
        let pattern = query.pattern.trim();
        if pattern.is_empty() {
            return Ok(GrepResult {
                matches: Vec::new(),
                truncated: false,
            });
        }

        let mut args: Vec<String> =
            vec!["grep".into(), "-n".into(), "-I".into(), "--no-color".into()];
        if !query.case_sensitive {
            args.push("-i".into());
        }
        args.push(if query.regex {
            "-E".into()
        } else {
            "-F".into()
        });
        if query.include_untracked {
            args.push("--untracked".into());
        }
        args.push("-e".into());
        args.push(pattern.to_string());
        let pathspecs =
            build_grep_pathspecs(query.path_filter.as_deref(), query.path_exclude.as_deref());
        if !pathspecs.is_empty() {
            args.push("--".into());
            args.extend(pathspecs);
        }

        let refs: Vec<&str> = args.iter().map(String::as_str).collect();
        let out = self.output_read_job(&refs, cancel)?;
        if !out.success {
            let stderr = out.stderr.trim();
            if (out.stdout.is_empty() && stderr.is_empty()) || is_no_commits_yet_error(&out.stderr)
            {
                return Ok(GrepResult {
                    matches: Vec::new(),
                    truncated: false,
                });
            }
            return Err(translate(&refs, &out.stdout_string(), &out.stderr));
        }
        Ok(parse_grep(&out.stdout_string()))
    }

    fn is_ancestor(&self, maybe_ancestor: &str, maybe_descendant: &str) -> GitResult<bool> {
        let out = run_git(
            &self.repo_path,
            &[
                "merge-base",
                "--is-ancestor",
                maybe_ancestor,
                maybe_descendant,
            ],
        )
        .map_err(io_error)?;
        Ok(out.success)
    }

    /// `source` を `target` にマージした場合の結果をプレビューする（非破壊）。
    fn merge_preview_one(&self, source: &str, target: &str) -> GitResult<MergePreview> {
        // 1. source が既に target の祖先 → target には source の内容が含まれている。
        if self.is_ancestor(source, target)? {
            return Ok(MergePreview {
                branch: target.to_string(),
                outcome: MergeOutcome::UpToDate,
                conflict_files: None,
            });
        }
        // 2. target が source の祖先 → target を source へ早送りできる。
        if self.is_ancestor(target, source)? {
            return Ok(MergePreview {
                branch: target.to_string(),
                outcome: MergeOutcome::FastForward,
                conflict_files: None,
            });
        }

        // 3. 実マージなしに結果を判定する（git >= 2.38 の `merge-tree --write-tree`）。
        //    リポジトリには一切変更を加えない。
        let out = run_git(
            &self.repo_path,
            &["merge-tree", "--write-tree", "--name-only", target, source],
        )
        .map_err(io_error)?;
        let stdout_text = out.stdout_string();

        if out.success {
            return Ok(MergePreview {
                branch: target.to_string(),
                outcome: MergeOutcome::Clean,
                conflict_files: None,
            });
        }

        if looks_like_unsupported_merge_tree(&stdout_text, &out.stderr) {
            // 古い git（--write-tree 未対応、例: 2.36）。`merge-tree` では判定できないため、
            // 一時 detached worktree で実際に試験マージして正確に Clean/Conflict を判定する
            // （非破壊: 実ブランチや作業ツリーには一切触れず、常に merge --abort + worktree
            // 片付けまで行う）。
            let (outcome, files) = self.trial_merge_conflict_check(source, target);
            return Ok(MergePreview {
                branch: target.to_string(),
                outcome,
                conflict_files: files,
            });
        }

        let files = parse_merge_tree_conflicts(&stdout_text);
        Ok(MergePreview {
            branch: target.to_string(),
            outcome: MergeOutcome::Conflict,
            conflict_files: Some(files),
        })
    }

    /// 古い git（`merge-tree --write-tree` 非対応）用フォールバック:
    /// `target` を **detached**（`--detach`）で一時 worktree にチェックアウトし、
    /// その中で `source` を `--no-commit --no-ff` で試験マージして Clean/Conflict を判定する。
    ///
    /// - `--detach` のため target のブランチ ref 自体は一切動かない（実ブランチ・実作業ツリーは無傷）。
    /// - 成功（exit 0）→ Clean。`--no-commit` はステージ済み変更を残すため、
    ///   `merge --abort` で必ず巻き戻してから worktree を片付ける。
    /// - 失敗（競合）→ Conflict。`diff --name-only --diff-filter=U` で競合ファイルを収集し、
    ///   同じく `merge --abort` で巻き戻す。
    /// - worktree の作成自体に失敗した場合（判定不能）は、安全側の Conflict（ファイル一覧なし）
    ///   にフォールバックする（プレビュー全体をエラーにはしない）。
    /// - worktree は成功・失敗いずれの経路でも必ず片付ける（`worktree_merge` と同様の後始末）。
    fn trial_merge_conflict_check(
        &self,
        source: &str,
        target: &str,
    ) -> (MergeOutcome, Option<Vec<String>>) {
        let tmp_dir = match self.fresh_worktree_path() {
            Ok(p) => p,
            Err(_) => return (MergeOutcome::Conflict, None),
        };
        let tmp_str = tmp_dir.to_string_lossy().into_owned();

        // --detach: target のブランチ ref はチェックアウトしない（実ブランチを動かさない）。
        if self
            .run(&["worktree", "add", "--detach", &tmp_str, target])
            .is_err()
        {
            let _ = run_git(&self.repo_path, &["worktree", "prune"]);
            return (MergeOutcome::Conflict, None);
        }

        let merge_out = run_git(&tmp_dir, &["merge", "--no-commit", "--no-ff", source]);

        let result = match merge_out {
            Ok(out) if out.success => {
                // Clean。--no-commit のためインデックスに変更が残っているので abort で巻き戻す。
                let _ = run_git(&tmp_dir, &["merge", "--abort"]);
                (MergeOutcome::Clean, None)
            }
            Ok(_) => {
                // Conflict。中断する前に競合ファイル一覧を取得しておく。
                let files = match run_git(
                    &tmp_dir,
                    &["diff", "--no-ext-diff", "--name-only", "--diff-filter=U"],
                ) {
                    Ok(o) if o.success => o
                        .stdout_string()
                        .lines()
                        .map(|l| l.trim())
                        .filter(|l| !l.is_empty())
                        .map(|l| l.to_string())
                        .collect(),
                    _ => Vec::new(),
                };
                let _ = run_git(&tmp_dir, &["merge", "--abort"]);
                (MergeOutcome::Conflict, Some(files))
            }
            Err(_) => {
                // merge コマンド自体を起動できなかった。判定不能として安全側へ倒す。
                (MergeOutcome::Conflict, None)
            }
        };

        // 常に worktree を片付ける（成功・失敗どちらの経路でも stray worktree を残さない）。
        let _ = run_git(
            &self.repo_path,
            &["worktree", "remove", "--force", &tmp_str],
        );
        let _ = run_git(&self.repo_path, &["worktree", "prune"]);
        if tmp_dir.exists() {
            let _ = std::fs::remove_dir_all(&tmp_dir);
        }

        result
    }

    /// target を FF 更新（checkout せず）: `git fetch . <source>:<target>`。
    /// FF でなければ git 自体が拒否してエラーになる。
    fn ff_update_branch(&self, source: &str, target: &str) -> GitResult<()> {
        let refspec = format!("{source}:{target}");
        self.run(&["fetch", ".", &refspec])?;
        Ok(())
    }

    /// 一時 worktree 用の未使用パスを `.git/astrolabe-fanout/` 配下に用意する。
    fn fresh_worktree_path(&self) -> GitResult<PathBuf> {
        let base = self.repo_path.join(".git").join("astrolabe-fanout");
        std::fs::create_dir_all(&base).map_err(|e| GitError {
            kind: GitErrorKind::Unknown,
            message: "一時ワークツリー用フォルダを作成できませんでした。".into(),
            raw: Some(e.to_string()),
            actions: vec![],
        })?;

        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        for i in 0..1000u32 {
            let candidate = base.join(format!("wt-{}-{}-{}", std::process::id(), nanos, i));
            if !candidate.exists() {
                return Ok(candidate);
            }
        }
        Err(GitError {
            kind: GitErrorKind::Unknown,
            message: "一時ワークツリーのパスを決定できませんでした。".into(),
            raw: None,
            actions: vec![],
        })
    }

    /// target を worktree にチェックアウトし、その中で source をマージする。
    /// 成功しても失敗しても worktree は必ず片付ける（stray worktree を残さない）。
    fn worktree_merge(&self, source: &str, target: &str) -> GitResult<()> {
        let tmp_dir = self.fresh_worktree_path()?;
        let tmp_str = tmp_dir.to_string_lossy().into_owned();

        // worktree 作成（target をチェックアウト）。ここで失敗したら worktree 自体が
        // 存在しないので、後片付けは worktree prune だけで十分。
        if let Err(e) = self.run(&["worktree", "add", &tmp_str, target]) {
            let _ = run_git(&self.repo_path, &["worktree", "prune"]);
            return Err(e);
        }

        let merge_out = run_git(&tmp_dir, &["merge", "--no-edit", source]);

        let result: GitResult<()> = match merge_out {
            Ok(out) if out.success => Ok(()),
            Ok(out) => {
                // プレビューでは Clean だったのに実マージが失敗した予期しないケース。
                // マージを中断してからエラーにする。
                let _ = run_git(&tmp_dir, &["merge", "--abort"]);
                Err(translate(&["merge"], &out.stdout_string(), &out.stderr))
            }
            Err(e) => {
                let _ = run_git(&tmp_dir, &["merge", "--abort"]);
                Err(io_error(e))
            }
        };

        // 常に worktree を片付ける（成功・失敗どちらの経路でも stray worktree を残さない）。
        let _ = run_git(
            &self.repo_path,
            &["worktree", "remove", "--force", &tmp_str],
        );
        let _ = run_git(&self.repo_path, &["worktree", "prune"]);
        if tmp_dir.exists() {
            let _ = std::fs::remove_dir_all(&tmp_dir);
        }

        result
    }

    /// 現在のブランチ名。detached HEAD 等で取得できない場合は None。
    fn current_branch_name(&self) -> Option<String> {
        let out = run_git(&self.repo_path, &["symbolic-ref", "--short", "-q", "HEAD"]).ok()?;
        if !out.success {
            return None;
        }
        let name = out.stdout_string().trim().to_string();
        if name.is_empty() {
            None
        } else {
            Some(name)
        }
    }

    /// 現在のブランチに upstream（追跡ブランチ）が設定されていないかどうか。
    /// `git rev-parse --abbrev-ref --symbolic-full-name @{upstream}` の成否で判定する。
    /// detached HEAD 等でブランチ名自体が取れない場合は「設定不要」（false）として扱い、
    /// 通常どおり `git push` にそのまま任せる。
    fn needs_upstream_setup(&self) -> bool {
        let Some(branch) = self.current_branch_name() else {
            return false;
        };
        let upstream_arg = format!("{branch}@{{upstream}}");
        match run_git(
            &self.repo_path,
            &[
                "rev-parse",
                "--abbrev-ref",
                "--symbolic-full-name",
                &upstream_arg,
            ],
        ) {
            Ok(out) => !out.success,
            Err(_) => false,
        }
    }

    /// `update_branch` と同じ方式で target の upstream リモートを解決し、push する。
    fn push_branch(&self, branch: &str) -> GitResult<()> {
        let remote = match self.get_config(&format!("branch.{branch}.remote"), false)? {
            Some(r) if !r.is_empty() => r,
            _ => return Err(no_upstream_error(branch)),
        };
        self.run(&["push", &remote, branch])?;
        Ok(())
    }

    /// push=true のとき、FastForward/Merged だった target に対して push を試みる。
    /// push の失敗はマージ自体の成功を無効にしない（pushed=false + message 追記のみ）。
    fn apply_push(&self, target: &str, result: &mut FanoutResult) {
        match self.push_branch(target) {
            Ok(()) => result.pushed = Some(true),
            Err(e) => {
                result.pushed = Some(false);
                result.message = Some(match result.message.take() {
                    Some(existing) => format!("{existing} / push失敗: {}", e.message),
                    None => format!("push失敗: {}", e.message),
                });
            }
        }
    }

    /// fanout の書き込み対象を「実際に書き込めるローカルブランチ名」へ解決する。
    ///
    /// - `refs/heads/<target>` があればローカルブランチ → そのまま使う（note なし）。
    /// - フルのリモート追跡 ref（例 "origin/foo"）なら、先頭のリモート名セグメントを落とした
    ///   ローカル名（"foo"）を作る。add_worktree と同じ DWIM の考え方:
    ///     - 同名ローカルが既にあればそれを使う（作り直さない。ユーザが既に「落として」いる想定）。
    ///     - 無ければ `git branch --track <local> <ref>` でリモートから作成してから使う
    ///       （＝「一度ローカルに取得してから作業」。リモートには一切触れない＝ push しない）。
    /// - どちらでもない（未知の ref）なら target をそのまま返し、後段の解決/失敗に委ねる。
    ///
    /// 返り値 `Ok((effective_local, note))`。note はローカル化した旨のメッセージ（無ければ None）。
    fn localize_target(&self, target: &str) -> GitResult<(String, Option<String>)> {
        let is_local = self
            .run(&[
                "show-ref",
                "--verify",
                "--quiet",
                &format!("refs/heads/{target}"),
            ])
            .is_ok();
        if is_local {
            return Ok((target.to_string(), None));
        }
        let is_full_remote_ref = self
            .run(&[
                "show-ref",
                "--verify",
                "--quiet",
                &format!("refs/remotes/{target}"),
            ])
            .is_ok();
        if !is_full_remote_ref {
            return Ok((target.to_string(), None));
        }
        let local_name = target.splitn(2, '/').nth(1).unwrap_or(target).to_string();
        let local_exists = self
            .run(&[
                "show-ref",
                "--verify",
                "--quiet",
                &format!("refs/heads/{local_name}"),
            ])
            .is_ok();
        if local_exists {
            return Ok((
                local_name.clone(),
                Some(format!(
                    "既存のローカルブランチ {local_name} へマージしました（{target}）"
                )),
            ));
        }
        // リモート追跡 ref からローカルブランチを作成（追跡付き）。リモートへの反映はしない。
        self.run(&["branch", "--track", &local_name, target])?;
        Ok((
            local_name.clone(),
            Some(format!(
                "リモート {target} をローカル {local_name} として取得してマージしました"
            )),
        ))
    }

    /// 1 target に対する fanout_merge の実処理。個別の失敗は Err にせず Error として返す。
    /// リモート追跡ブランチが渡された場合は localize_target でローカルブランチに解決してから
    /// マージする（リモートへは push しない）。結果の `branch` はユーザが選んだ元の名前を保つ。
    fn fanout_merge_one(
        &self,
        source: &str,
        target: &str,
        current_branch: &str,
        push: bool,
    ) -> FanoutResult {
        // 表示は元の選択名、実際の書き込みは localize 後のローカルブランチに対して行う。
        let label = target.to_string();
        let err = |message: String| FanoutResult {
            branch: label.clone(),
            outcome: FanoutOutcome::Error,
            pushed: None,
            message: Some(message),
        };

        // リモート追跡 ref → 書き込み可能なローカルブランチへ解決（必要なら remote から作成）。
        let (effective, note) = match self.localize_target(target) {
            Ok(v) => v,
            Err(e) => return err(e.message),
        };

        if effective == current_branch || target == current_branch {
            return err(
                "現在のブランチはスキップしました（切り替えてから実行してください）".to_string(),
            );
        }

        // note があれば message に載せる（無ければそのまま）ヘルパ。
        let merge_note = |base: Option<String>| -> Option<String> {
            match (base, note.clone()) {
                (Some(b), Some(n)) => Some(format!("{n} / {b}")),
                (Some(b), None) => Some(b),
                (None, n) => n,
            }
        };

        let preview = match self.merge_preview_one(source, &effective) {
            Ok(p) => p,
            Err(e) => return err(merge_note(Some(e.message)).unwrap_or_default()),
        };

        match preview.outcome {
            MergeOutcome::UpToDate => FanoutResult {
                branch: label,
                outcome: FanoutOutcome::UpToDate,
                pushed: None,
                message: merge_note(None),
            },
            MergeOutcome::Conflict => FanoutResult {
                branch: label,
                outcome: FanoutOutcome::Conflict,
                pushed: None,
                message: merge_note(None),
            },
            MergeOutcome::FastForward => match self.ff_update_branch(source, &effective) {
                Ok(()) => {
                    let mut result = FanoutResult {
                        branch: label,
                        outcome: FanoutOutcome::FastForward,
                        pushed: None,
                        message: merge_note(None),
                    };
                    if push {
                        self.apply_push(&effective, &mut result);
                    }
                    result
                }
                Err(e) => err(merge_note(Some(e.message)).unwrap_or_default()),
            },
            MergeOutcome::Clean => match self.worktree_merge(source, &effective) {
                Ok(()) => {
                    let mut result = FanoutResult {
                        branch: label,
                        outcome: FanoutOutcome::Merged,
                        pushed: None,
                        message: merge_note(None),
                    };
                    if push {
                        self.apply_push(&effective, &mut result);
                    }
                    result
                }
                Err(e) => err(merge_note(Some(e.message)).unwrap_or_default()),
            },
        }
    }
}

/// `merge-tree --write-tree` の非対応検出（古い git 用フォールバック判定）。
/// 2.38 未満では 3 引数必須の旧 `merge-tree <base> <branch1> <branch2>` しか無く、
/// `--write-tree` 系オプションを渡すと usage エラー（"usage: git merge-tree ..."）や
/// "unknown option" 相当のメッセージを返す。
fn looks_like_unsupported_merge_tree(stdout: &str, stderr: &str) -> bool {
    let haystack = format!("{stdout}\n{stderr}").to_lowercase();
    haystack.contains("usage: git merge-tree")
        || haystack.contains("unknown option")
        || haystack.contains("unrecognized option")
}

/// `git merge-tree --write-tree --name-only <target> <source>` の失敗時出力から
/// 競合ファイルパスを緩くパースする。
/// 想定フォーマット: 1行目=結果ツリー OID、続けて競合パス（--name-only で1行1パス）、
/// 空行、その後に "Auto-merging" 等の付随メッセージ。空行が来る前の非空行をすべて
/// パスとして扱う（フォーマット差異に対して寛容にする）。
fn parse_merge_tree_conflicts(stdout: &str) -> Vec<String> {
    let mut lines = stdout.lines();
    let _tree_oid = lines.next(); // 1行目は常にツリー OID

    let mut files = Vec::new();
    let mut seen = HashSet::new();
    for line in lines {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            break;
        }
        if seen.insert(trimmed.to_string()) {
            files.push(trimmed.to_string());
        }
    }
    files
}

fn normalize_path(path: &str) -> String {
    path.replace('\\', "/")
}

/// 検索のパス絞り込み/除外を git の pathspec 列に変換する。
///
/// 素の入力をそのまま pathspec として渡すと、`src/ui` のような**先頭からのパス**でしか
/// 当たらず、`.ts` や `App` と入れた瞬間に 0 件になる（pathspec は部分一致ではない）。
/// そこでワイルドカードを含まない語は `*語*` に包んで部分一致にする。
///
/// git 2.36 での実測に基づく仕様:
/// - 素の glob（`*ui*`）はディレクトリ区切りも跨いで一致する。
/// - `:(icase)` で大文字小文字を無視できる（glob と併用可）。
/// - `:(exclude)` は include が無くても単独で機能する（除外だけの指定もそのまま通る）。
/// - `:(glob)` を付けると `**` の意味が変わり `**語**` は一致しなくなるので使わない。
///
/// 複数語は空白/カンマ区切り。include 同士は OR、exclude は最後に差し引かれる。
fn build_grep_pathspecs(include: Option<&str>, exclude: Option<&str>) -> Vec<String> {
    fn terms(input: Option<&str>) -> Vec<String> {
        input
            .unwrap_or("")
            .split([' ', '\t', ','])
            .map(str::trim)
            .filter(|t| !t.is_empty())
            .map(normalize_path)
            .collect()
    }
    /// ワイルドカードが無ければ部分一致になるよう包む。
    fn as_glob(term: &str) -> String {
        if term.contains('*') || term.contains('?') || term.contains('[') {
            term.to_string()
        } else {
            format!("*{term}*")
        }
    }

    let mut out = Vec::new();
    for t in terms(include) {
        out.push(format!(":(icase){}", as_glob(&t)));
    }
    for t in terms(exclude) {
        out.push(format!(":(exclude,icase){}", as_glob(&t)));
    }
    out
}

/// `git grep -n` の出力（`<path>:<line>:<text>` 形式）をパースする。
///
/// パスはリポジトリルートからの相対パスで `/` 区切りなので、コロンで 3 分割すれば
/// 安全に取り出せる（Windows のドライブレター `E:` は現れない）。行番号として
/// 解釈できない行は読み飛ばす（`--` の区切り行など）。
fn parse_grep(stdout: &str) -> GrepResult {
    let mut matches: Vec<GrepMatch> = Vec::new();
    let mut truncated = false;
    // 1ファイルあたりの件数。`git grep` に件数上限のオプションが無い（2.36 には -m が
    // 無い）ため、ここで打ち切る。1つの巨大ファイルのヒットで結果が埋まるのを防ぐ。
    let mut per_file: std::collections::HashMap<String, usize> = std::collections::HashMap::new();

    for line in stdout.lines() {
        if line.is_empty() {
            continue;
        }
        if matches.len() >= GREP_MAX_RESULTS {
            truncated = true;
            break;
        }
        let mut parts = line.splitn(3, ':');
        let path = match parts.next() {
            Some(p) if !p.is_empty() => p,
            _ => continue,
        };
        let line_no = match parts.next().and_then(|n| n.trim().parse::<u32>().ok()) {
            Some(n) => n,
            // 行番号が取れない＝ヒット行ではない（区切り等）。
            None => continue,
        };
        let count = per_file.entry(path.to_string()).or_insert(0);
        if *count >= GREP_MAX_PER_FILE {
            truncated = true;
            continue;
        }
        *count += 1;

        let text = parts.next().unwrap_or("");
        matches.push(GrepMatch {
            path: path.to_string(),
            line: line_no,
            text: text.chars().take(GREP_LINE_CAP).collect(),
        });
    }

    GrepResult { matches, truncated }
}

/// 初回コミット前の空リポジトリ特有のエラー（HEAD/コミットがまだ存在しない）かどうかを判定する。
/// このクラスのエラーだけを緩く（空 Vec / 既定値）扱い、それ以外の失敗は通常どおり伝播させる
/// （`merge_base`/`unpushed_commits` と同じ「非ゼロ終了を緩く扱う」方針を stderr 文言判定で行う版）。
fn is_no_commits_yet_error(stderr: &str) -> bool {
    let lower = stderr.to_lowercase();
    lower.contains("does not have any commits yet")
        || lower.contains("bad revision 'head'")
        // `git restore --staged` 等が初回コミット前に出す文言。HEAD が存在しないことを指す。
        || lower.contains("could not resolve head")
        // 例: `rev-list --count HEAD` の "ambiguous argument 'HEAD': unknown revision or
        // path not in the working tree." のように、HEAD 絡みの "unknown revision" のみ対象にする
        // （無関係な無効 ref 指定まで緩く握り潰さないよう HEAD 言及を条件にする）。
        || (lower.contains("unknown revision") && lower.contains("head"))
}

/// 絶対パスを Windows の拡張長パス（`\\?\...`）へ変換する。
/// このプレフィックスはファイル名の Win32 側の解釈（`nul`/`con`/`prn` 等の予約デバイス名
/// 扱いや MAX_PATH 制限）をバイパスするため、`git clean` が消せない予約名ファイルを
/// 直接 `remove_file`/`remove_dir_all` するのに使う。既に `\\?\` 済みならそのまま返す。
#[cfg(windows)]
fn to_extended_length_path(path: &Path) -> PathBuf {
    let s = path.to_string_lossy().replace('/', "\\");
    if s.starts_with(r"\\?\") {
        PathBuf::from(s)
    } else {
        PathBuf::from(format!(r"\\?\{s}"))
    }
}

/// `delete_untracked`/`clean_all` が `git clean` を実行した後、まだディスク上に残っている
/// パス（`nul` 等の Windows 予約デバイス名で `git clean` が削除できなかったもの）を
/// 拡張長パス経由で強制削除する。個々の削除失敗はベストエフォートで無視する
/// （コマンド全体は失敗させない）。Windows 以外では no-op。
#[cfg(windows)]
fn force_remove_reserved(repo_path: &Path, rel_path: &str) {
    let normalized = rel_path.replace('/', "\\");
    let abs = repo_path.join(normalized);
    let extended = to_extended_length_path(&abs);
    if !extended.exists() {
        return;
    }
    if extended.is_dir() {
        let _ = std::fs::remove_dir_all(&extended);
    } else {
        let _ = std::fs::remove_file(&extended);
    }
}

#[cfg(not(windows))]
fn force_remove_reserved(_repo_path: &Path, _rel_path: &str) {}

/// `git name-rev --name-only --always MERGE_HEAD` の出力を素のブランチ風の名前へ整える。
/// 先頭の `remotes/` を外し、`~<n>` / `^<n>` / `^0` / `@{...}` 等の相対サフィックスを落とす。
fn clean_name_rev(name: &str) -> String {
    let mut s = name.trim();
    s = s.strip_prefix("remotes/").unwrap_or(s);

    // 最初に現れる相対指定子（~ ^ @）以降を切り落とす。
    let cut = s
        .find(|c| c == '~' || c == '^' || c == '@')
        .unwrap_or(s.len());
    s[..cut].trim().to_string()
}

/// `update_branch` 用: upstream が設定されていないブランチに対するエラー。
fn no_upstream_error(branch: &str) -> GitError {
    GitError {
        kind: GitErrorKind::Unknown,
        message: format!("ブランチ '{branch}' に upstream（追跡ブランチ）が設定されていません。"),
        raw: None,
        actions: vec![],
    }
}

fn push_path_filter(args: &mut Vec<String>, path: &Option<String>) {
    if let Some(p) = path {
        args.push("--".into());
        args.push(normalize_path(p));
    }
}

/// `git config --get-regexp` の1行 "<key> <value...>" を分割する。
/// key はキー名（スペースを含まない）、value は残り全体（前後トリムなし、そのまま）。
/// key しか無い行（値が空）は value="" として返す。空行は None。
fn parse_config_regexp_line(line: &str) -> Option<(String, String)> {
    let line = line.trim_end_matches(['\r', '\n']);
    if line.trim().is_empty() {
        return None;
    }
    let mut parts = line.splitn(2, ' ');
    let key = parts.next()?.trim().to_string();
    if key.is_empty() {
        return None;
    }
    let value = parts.next().unwrap_or("").to_string();
    Some((key, value))
}

/// config の値からプログラム部分を取り出す。
/// 先頭が `"` の場合は閉じ `"` までの中身をそのままプログラム名とする
/// （スペースを含む引用パス対応）。それ以外は最初の空白区切りトークン。
fn parse_program_from_value(value: &str) -> String {
    let v = value.trim();
    if let Some(rest) = v.strip_prefix('"') {
        if let Some(end) = rest.find('"') {
            return rest[..end].to_string();
        }
    }
    v.split_whitespace().next().unwrap_or("").to_string()
}

/// `program` が実行不可能（見つからない）かどうかを判定する。
/// - パス区切りを含む（絶対/相対パス）→ ファイル存在チェック。Windows では `.exe` 追加も試す。
/// - 裸のコマンド名 → `PATH` の各ディレクトリを探索（Windows では `PATHEXT` の拡張子も試す）。
fn program_is_missing(program: &str) -> bool {
    if program.is_empty() {
        return true;
    }

    let has_sep = program.contains('/') || program.contains('\\');
    if has_sep {
        if Path::new(program).is_file() {
            return false;
        }
        #[cfg(windows)]
        {
            if !program.to_ascii_lowercase().ends_with(".exe") {
                let with_exe = format!("{program}.exe");
                if Path::new(&with_exe).is_file() {
                    return false;
                }
            }
        }
        true
    } else {
        !find_in_path(program)
    }
}

/// 裸のコマンド名を `PATH` 上で探す。Windows では各ディレクトリで素の名前に加え、
/// `PATHEXT`（既定 `.COM;.EXE;.BAT;.CMD`）の拡張子を付けた候補も試す。
fn find_in_path(program: &str) -> bool {
    let Some(path_var) = std::env::var_os("PATH") else {
        return false;
    };

    #[cfg(windows)]
    let exts: Vec<String> = {
        let pathext =
            std::env::var("PATHEXT").unwrap_or_else(|_| ".COM;.EXE;.BAT;.CMD".to_string());
        pathext
            .split(';')
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string())
            .collect()
    };

    for dir in std::env::split_paths(&path_var) {
        let candidate = dir.join(program);
        if candidate.is_file() {
            return true;
        }
        #[cfg(windows)]
        {
            for ext in &exts {
                let with_ext = dir.join(format!("{program}{ext}"));
                if with_ext.is_file() {
                    return true;
                }
            }
        }
    }
    false
}

fn diff_base_args(opts: &DiffOptions) -> Vec<String> {
    // --no-ext-diff: アプリは diff を自前でパース/描画するため、git config の
    // diff.*.command（外部 diff ドライバ）を絶対に使わせない。壊れた/削除残骸の
    // ドライバ設定（例: git-xl 削除後の diff.xl.command）があっても影響を受けない。
    let mut args: Vec<String> = vec![
        "diff".into(),
        "--no-color".into(),
        "--no-ext-diff".into(),
        "--find-renames".into(),
    ];
    match opts.whitespace {
        WhitespaceMode::All => args.push("-w".into()),
        WhitespaceMode::Trim => args.push("--ignore-space-at-eol".into()),
        WhitespaceMode::None => {}
    }
    if opts.ignore_cr_at_eol {
        args.push("--ignore-cr-at-eol".into());
    }
    args.push(format!("-U{}", opts.context_lines));
    args
}

fn diff_summary_base_args(opts: &DiffOptions) -> Vec<String> {
    let mut args = diff_base_args(opts);
    args.push("--name-status".into());
    args.push("-z".into());
    args
}

fn looks_binary(bytes: &[u8]) -> bool {
    let n = bytes.len().min(BINARY_SNIFF_LEN);
    bytes[..n].contains(&0)
}

fn repo_info(path: &Path) -> GitResult<RepoInfo> {
    let check = run_git(path, &["rev-parse", "--is-inside-work-tree"]).map_err(io_error)?;
    if !check.success {
        return Err(translate(
            &["rev-parse"],
            &check.stdout_string(),
            &check.stderr,
        ));
    }

    let head_out = run_git(path, &["symbolic-ref", "--short", "-q", "HEAD"]).map_err(io_error)?;
    let (head, detached) = if head_out.success {
        (Some(head_out.stdout_string().trim().to_string()), false)
    } else {
        let rp = run_git(path, &["rev-parse", "--short", "HEAD"]).map_err(io_error)?;
        if rp.success {
            (Some(rp.stdout_string().trim().to_string()), true)
        } else {
            // コミットが1つも存在しない空リポジトリ
            (None, false)
        }
    };

    Ok(RepoInfo {
        path: path.to_string_lossy().into_owned(),
        head,
        detached,
    })
}

impl GitCli {
    pub fn spreadsheet_model_cancelable(
        &self,
        path: &str,
        r#ref: &ContentRef,
        cancel: &AtomicBool,
    ) -> GitResult<SpreadsheetModel> {
        self.spreadsheet_model_impl(path, r#ref, Some(cancel))
    }

    fn spreadsheet_model_impl(
        &self,
        path: &str,
        r#ref: &ContentRef,
        cancel: Option<&AtomicBool>,
    ) -> GitResult<SpreadsheetModel> {
        let zip_path = self.spreadsheet_zip_path(path, r#ref, cancel)?;
        check_cancel(cancel)?;
        let file = std::fs::File::open(zip_path).map_err(io_error)?;
        parse_xlsx_reader_impl(file, cancel)
    }

    pub fn spreadsheet_part_cancelable(
        &self,
        path: &str,
        r#ref: &ContentRef,
        part_name: &str,
        cancel: &AtomicBool,
    ) -> GitResult<Option<String>> {
        self.spreadsheet_part_impl(path, r#ref, part_name, Some(cancel))
    }

    fn spreadsheet_part_impl(
        &self,
        path: &str,
        r#ref: &ContentRef,
        part_name: &str,
        cancel: Option<&AtomicBool>,
    ) -> GitResult<Option<String>> {
        let zip_path = self.spreadsheet_zip_path(path, r#ref, cancel)?;
        check_cancel(cancel)?;
        let file = std::fs::File::open(zip_path).map_err(io_error)?;
        let mut zip = match zip::ZipArchive::new(file) {
            Ok(zip) => zip,
            Err(_) => return Ok(None),
        };
        if !spreadsheet_archive_within_limits(&mut zip)
            || !part_name.starts_with("xl/media/")
            || std::path::Path::new(part_name)
                .components()
                .any(|component| !matches!(component, std::path::Component::Normal(_)))
        {
            return Ok(None);
        }
        check_cancel(cancel)?;
        let mut file = match zip.by_name(part_name) {
            Ok(file) => file,
            Err(_) => return Ok(None),
        };
        const PART_MAX_BYTES: u64 = 25 * 1024 * 1024;
        if file.size() > PART_MAX_BYTES {
            return Ok(None);
        }

        let mut buf = Vec::with_capacity(file.size() as usize);
        let mut chunk = [0_u8; 64 * 1024];
        loop {
            check_cancel(cancel)?;
            let read = file.read(&mut chunk).map_err(io_error)?;
            if read == 0 {
                break;
            }
            if (buf.len() + read) as u64 > PART_MAX_BYTES {
                return Ok(None);
            }
            buf.extend_from_slice(&chunk[..read]);
        }
        let ext = std::path::Path::new(part_name)
            .extension()
            .and_then(|ext| ext.to_str())
            .map(|ext| ext.to_ascii_lowercase());
        let mime = match ext.as_deref().and_then(mime_for_ext) {
            Some(mime) => mime,
            None => return Ok(None),
        };
        let b64 = base64::engine::general_purpose::STANDARD.encode(&buf);
        Ok(Some(format!("data:{mime};base64,{b64}")))
    }
}

impl GitService for GitCli {
    fn open_repo(&self, path: &str) -> GitResult<RepoInfo> {
        repo_info(Path::new(path))
    }

    fn current_repo(&self) -> GitResult<Option<RepoInfo>> {
        Ok(Some(repo_info(&self.repo_path)?))
    }

    fn clone_repo(&self, opts: &CloneOptions) -> GitResult<RepoInfo> {
        // クローン先はまだ存在しないことがあるため `-C` は使わず、URL/path を直接渡す。
        let args = crate::git::build_clone_args(opts, false);

        let arg_refs: Vec<&str> = args.iter().map(|s| s.as_str()).collect();
        let out = run_git_no_cwd(&arg_refs).map_err(io_error)?;
        if !out.success {
            return Err(translate(&arg_refs, &out.stdout_string(), &out.stderr));
        }

        repo_info(Path::new(&opts.path))
    }

    fn init(&self, path: &str) -> GitResult<RepoInfo> {
        std::fs::create_dir_all(path).map_err(|e| GitError {
            kind: GitErrorKind::Unknown,
            message: "フォルダを作成できませんでした。".into(),
            raw: Some(e.to_string()),
            actions: vec![],
        })?;

        let out = run_git_no_cwd(&["init", path]).map_err(io_error)?;
        if !out.success {
            return Err(translate(&["init"], &out.stdout_string(), &out.stderr));
        }

        repo_info(Path::new(path))
    }

    fn remove_index_lock(&self) -> GitResult<()> {
        // `.git` は worktree/submodule ではファイルのこともあるが、通常ケースの
        // `<repo_root>/.git/index.lock` を直接対象にする。この1ファイル以外は絶対に消さない。
        let lock_path = self.repo_path.join(".git").join("index.lock");
        if !lock_path.exists() {
            // 冪等: ロックが無ければ成功扱い（エラーにしない）。
            return Ok(());
        }
        std::fs::remove_file(&lock_path).map_err(|e| GitError {
            kind: GitErrorKind::Unknown,
            message: "ロックファイルを削除できませんでした。".into(),
            raw: Some(e.to_string()),
            actions: vec![],
        })
    }

    fn log(&self, opts: &LogOptions) -> GitResult<Vec<Commit>> {
        let mut args: Vec<String> = vec![
            "log".into(),
            "--date=raw".into(),
            format!("--pretty=format:{LOG_FORMAT}"),
        ];
        args.push(format!("--skip={}", opts.skip));
        if opts.limit > 0 {
            args.push(format!("--max-count={}", opts.limit));
        }
        // 正規表現モード: --grep/--author を拡張正規表現(-E)扱いにする。
        // pickaxe（下の -S）は --pickaxe-regex で正規表現化する（-G は元から正規表現）。
        let regex = opts.regex == Some(true);
        if regex {
            args.push("-E".into());
        }
        if let Some(grep) = &opts.grep {
            if !grep.is_empty() {
                args.push(format!("--grep={grep}"));
            }
        }
        if let Some(author) = &opts.author {
            if !author.is_empty() {
                args.push(format!("--author={author}"));
            }
        }
        if let Some(since) = &opts.since {
            if !since.is_empty() {
                args.push(format!("--since={since}"));
            }
        }
        if let Some(until) = &opts.until {
            if !until.is_empty() {
                args.push(format!("--until={until}"));
            }
        }
        if let Some(pickaxe) = &opts.pickaxe {
            if !pickaxe.is_empty() {
                match opts.pickaxe_mode {
                    // -G: 追加/削除行が語（正規表現）に一致する全コミット。-G は元から正規表現。
                    Some(PickaxeMode::Modify) => args.push(format!("-G{pickaxe}")),
                    // 既定（AddRemove）: -S（既定はリテラル pickaxe。出現数が変わったコミット）。
                    // regex モードのときは --pickaxe-regex を添えて -S を正規表現扱いにする。
                    Some(PickaxeMode::AddRemove) | None => {
                        args.push(format!("-S{pickaxe}"));
                        if regex {
                            args.push("--pickaxe-regex".into());
                        }
                    }
                }
            }
        }
        if let Some(refs) = &opts.refs {
            for r in refs {
                if !r.is_empty() {
                    args.push(r.clone());
                }
            }
        }
        // --follow は単一 pathspec のときのみ有効。path が空/None なら黙ってスキップする。
        if opts.follow == Some(true) {
            if let Some(p) = &opts.path {
                if !p.is_empty() {
                    args.push("--follow".into());
                }
            }
        }
        push_path_filter(&mut args, &opts.path);

        let arg_refs: Vec<&str> = args.iter().map(|s| s.as_str()).collect();
        // 初回コミット前の空リポジトリでは `git log` が
        // "fatal: your current branch 'master' does not have any commits yet" で失敗する。
        // これはエラーではなく「履歴が空」という正常状態なので、緩く空 Vec を返す
        // （`merge_base`/`unpushed_commits` と同じ緩い判定パターン）。それ以外の失敗は通常どおり伝播する。
        let out = run_git(&self.repo_path, &arg_refs).map_err(io_error)?;
        if !out.success {
            if is_no_commits_yet_error(&out.stderr) {
                return Ok(Vec::new());
            }
            return Err(translate(&arg_refs, &out.stdout_string(), &out.stderr));
        }
        Ok(parse_log(&out.stdout_string()))
    }

    fn list_files(&self, r#ref: Option<&str>) -> GitResult<Vec<String>> {
        // ref=None は作業ツリーのファイル、Some はその ref のツリー
        // （git ls-tree -r --name-only <ref>）。別ブランチ履歴の検索候補用。
        //
        // 作業ツリー側は追跡ファイル（--cached）に加えて未追跡ファイル（--others）も返す。
        // Ctrl+P のクイックオープンがこれを母集団に使うため、--cached だけだと
        // 「まだコミットしていない新規ファイルが検索に出てこない」ことになる。
        // --exclude-standard で .gitignore 等を尊重し、ビルド生成物は候補に入れない。
        let text = match r#ref {
            None => self.text(&["ls-files", "--cached", "--others", "--exclude-standard"])?,
            Some(r) => self.text(&["ls-tree", "-r", "--name-only", r])?,
        };
        // --cached と --others は排他だが、念のため重複を畳んでから安定順で返す。
        let mut files: Vec<String> = text
            .lines()
            .map(|l| l.trim())
            .filter(|l| !l.is_empty())
            .map(|l| l.to_string())
            .collect();
        files.sort();
        files.dedup();
        Ok(files)
    }

    fn browse_list_dir(&self, rel_path: &str) -> GitResult<Vec<DirEntry>> {
        LocalFiles(&self.repo_path)
            .list_dir(rel_path)
            .map_err(local_read_error)
    }

    fn browse_list_files(&self) -> GitResult<Vec<String>> {
        LocalFiles(&self.repo_path)
            .list_files()
            .map_err(local_read_error)
    }

    fn status(&self) -> GitResult<WorkingStatus> {
        // --untracked-files=all: 未追跡ディレクトリを 1 行の `dir/` に畳まず、
        // 中の個々のファイルを列挙させる。畳まれた `dir/` 行はクリックすると
        // ディレクトリを diff しようとして失敗し（差分取得エラー）、直前に選択した
        // ファイルの差分が残ってしまう。ここで展開して根本から潰す。porcelain=v2 の
        // フォーマットは変わらず（`?` エントリが増えるだけ）parse_status はそのまま通る。
        let out = self.run(&[
            "status",
            "--porcelain=v2",
            "--branch",
            "--untracked-files=all",
            "-z",
        ])?;
        let mut status = parse_status(&out.stdout);
        // `git status` は未登録の入れ子リポジトリを未追跡ディレクトリとして返す。
        // そのまま stage すると 160000 (gitlink) になってしまうので、通常ファイルとは区別する。
        for change in &mut status.unstaged {
            let path = change.path.trim_end_matches('/');
            if path.is_empty() || !self.repo_path.join(path).join(".git").exists() {
                continue;
            }
            let tracked = self
                .text(&["ls-files", "--stage", "--", path])
                .map(|index| index.lines().any(|line| line.starts_with("160000 ")))
                .unwrap_or(false);
            change.embedded_repository = !tracked;
        }
        Ok(status)
    }

    fn diff(&self, spec: &DiffSpec) -> GitResult<Vec<FileDiff>> {
        self.diff_impl(spec, None)
    }

    fn diff_files(&self, spec: &DiffSpec) -> GitResult<Vec<FileDiffSummary>> {
        self.diff_files_impl(spec, None)
    }

    fn remerge_diff_paths(&self, commit: &str) -> GitResult<Vec<String>> {
        let parents = self.text(&["rev-list", "--parents", "-n", "1", commit])?;
        if parents.split_whitespace().count() < 3 {
            return Ok(vec![]);
        }
        // --name-only は patch 本文を捨てるので、解消箇所の有無を軽く一覧フィルターへ渡せる。
        let out = self.text(&[
            "show",
            "--remerge-diff",
            "--format=",
            "--name-only",
            "--no-renames",
            commit,
        ])?;
        let mut paths: Vec<String> = out
            .lines()
            .map(str::trim)
            .filter(|path| !path.is_empty())
            .map(ToOwned::to_owned)
            .collect();
        paths.sort();
        paths.dedup();
        Ok(paths)
    }

    fn file_size(&self, path: &str, r#ref: &ContentRef) -> GitResult<u64> {
        self.content_size(path, r#ref)
    }

    fn file_content(&self, path: &str, r#ref: &ContentRef) -> GitResult<FileContent> {
        let Some(bytes) = self.content_bytes_limited(path, r#ref, FILE_CONTENT_OMIT_THRESHOLD)?
        else {
            return Ok(FileContent {
                path: path.to_string(),
                text: String::new(),
                encoding: "utf-8".into(),
                is_binary: false,
                omitted: true,
            });
        };

        let is_binary = looks_binary(&bytes);
        let omitted = is_binary;
        let text = if omitted {
            String::new()
        } else {
            String::from_utf8_lossy(&bytes).into_owned()
        };

        Ok(FileContent {
            path: path.to_string(),
            text,
            encoding: "utf-8".into(),
            is_binary,
            omitted,
        })
    }

    fn grep(&self, query: &GrepQuery) -> GitResult<GrepResult> {
        self.grep_impl(query, None)
    }

    fn file_content_force_text(&self, path: &str, r#ref: &ContentRef) -> GitResult<FileContent> {
        let Some(bytes) = self.content_bytes_limited(path, r#ref, FORCE_TEXT_MAX_BYTES)? else {
            return Ok(FileContent {
                path: path.to_string(),
                text: String::new(),
                encoding: "utf-8".into(),
                is_binary: false,
                omitted: true,
            });
        };
        let is_binary = looks_binary(&bytes);

        // NUL はそのまま Monaco に渡すと行の扱いが壊れるので置換文字にする。
        // 本当のバイナリを開いた場合は文字化けするが、「それでも中を覗きたい」という
        // 明示的な要求に応えるための経路なので、読めるところだけ読ませる。
        let text = String::from_utf8_lossy(&bytes).replace('\0', "\u{FFFD}");

        Ok(FileContent {
            path: path.to_string(),
            text,
            encoding: "utf-8".into(),
            is_binary,
            omitted: false,
        })
    }

    fn file_data_url(&self, path: &str, r#ref: &ContentRef) -> GitResult<Option<String>> {
        // 画像/動画プレビュー用。`file_content` と同じバイト読み出しを行い、
        // MIME 判定できたものだけ base64 の data URL にして返す。
        const DATA_URL_MAX_BYTES: usize = 25 * 1024 * 1024;
        let Some(bytes) = self.content_bytes_limited(path, r#ref, DATA_URL_MAX_BYTES)? else {
            return Ok(None);
        };

        if bytes.is_empty() {
            return Ok(None);
        }
        // インライン化するには大きすぎるものは弾く（~25 MB）。
        let ext = std::path::Path::new(path)
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.to_ascii_lowercase());
        let mime = match ext.as_deref().and_then(mime_for_ext) {
            Some(m) => m,
            None => return Ok(None),
        };

        let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
        Ok(Some(format!("data:{mime};base64,{b64}")))
    }

    fn spreadsheet_model(&self, path: &str, r#ref: &ContentRef) -> GitResult<SpreadsheetModel> {
        let zip_path = self.spreadsheet_zip_path(path, r#ref, None)?;
        let file = std::fs::File::open(zip_path).map_err(io_error)?;
        Ok(parse_xlsx_reader(file))
    }

    /// xlsx/xlsm 内の任意パーツ（`xl/media/imageN.png` 等）をバイトごと取り出し、
    /// data URL 化する（P2: 画像プレビュー用の遅延取得）。パーツ不在・zip 破損・
    /// 巨大・拡張子不明のいずれもエラーにはせず `Ok(None)` に落とす（`file_data_url`
    /// と同じベストエフォート方針）。
    fn spreadsheet_part(
        &self,
        path: &str,
        r#ref: &ContentRef,
        part_name: &str,
    ) -> GitResult<Option<String>> {
        let zip_path = self.spreadsheet_zip_path(path, r#ref, None)?;
        let file = std::fs::File::open(zip_path).map_err(io_error)?;
        let mut zip = match zip::ZipArchive::new(file) {
            Ok(z) => z,
            Err(_) => return Ok(None),
        };
        if !spreadsheet_archive_within_limits(&mut zip)
            || !part_name.starts_with("xl/media/")
            || std::path::Path::new(part_name)
                .components()
                .any(|component| !matches!(component, std::path::Component::Normal(_)))
        {
            return Ok(None);
        }
        let file = match zip.by_name(part_name) {
            Ok(f) => f,
            Err(_) => return Ok(None),
        };

        // インライン化するには大きすぎるものは弾く（file_data_url と同じ ~25 MB 上限）。
        const PART_MAX_BYTES: u64 = 25 * 1024 * 1024;
        if file.size() > PART_MAX_BYTES {
            return Ok(None);
        }

        let mut buf = Vec::with_capacity(file.size() as usize);
        if file.take(PART_MAX_BYTES + 1).read_to_end(&mut buf).is_err()
            || buf.len() as u64 > PART_MAX_BYTES
        {
            return Ok(None);
        }
        let ext = std::path::Path::new(part_name)
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.to_ascii_lowercase());
        let mime = match ext.as_deref().and_then(mime_for_ext) {
            Some(m) => m,
            None => return Ok(None),
        };

        let b64 = base64::engine::general_purpose::STANDARD.encode(&buf);
        Ok(Some(format!("data:{mime};base64,{b64}")))
    }

    /// `git merge-base <a> <b>`。共通祖先のコミット id を返す。
    /// 共通祖先が無い（無関係な履歴で終了コード 1）場合はエラーではなく `Ok(None)` を返す
    /// （`is_ancestor` と同様、非ゼロ終了をここでは緩く扱う）。
    fn merge_base(&self, a: &str, b: &str) -> GitResult<Option<CommitId>> {
        let out = run_git(&self.repo_path, &["merge-base", a, b]).map_err(io_error)?;
        if !out.success {
            return Ok(None);
        }
        let id = out.stdout_string();
        let trimmed = id.lines().next().unwrap_or("").trim();
        if trimmed.is_empty() {
            Ok(None)
        } else {
            Ok(Some(trimmed.to_string()))
        }
    }

    /// `git rev-list --branches --not --remotes`。ローカルブランチにあってどのリモート
    /// 追跡refからも到達できないコミット（未push）を列挙する。リモートが無い/一致する
    /// リモート追跡refが無い等で非ゼロ終了した場合も、他の緩い判定系（merge_base 等）と
    /// 同様にエラーにはせず空配列にフォールバックする。
    fn unpushed_commits(&self) -> GitResult<Vec<CommitId>> {
        let out = run_git(
            &self.repo_path,
            &["rev-list", "--branches", "--not", "--remotes"],
        )
        .map_err(io_error)?;
        if !out.success {
            return Ok(Vec::new());
        }
        let text = out.stdout_string();
        Ok(text
            .lines()
            .map(|l| l.trim())
            .filter(|l| !l.is_empty())
            .map(|l| l.to_string())
            .collect())
    }

    fn stage(&self, paths: &[String]) -> GitResult<()> {
        if paths.is_empty() {
            return Ok(());
        }
        // 任意選択をフォルダへ丸めると、status取得後に増えた未選択ファイルまで
        // 巻き込む。分割実行は途中失敗時にindexが半端になる。Git標準の
        // pathspec-from-fileへNUL区切りで全件渡せば、1プロセスのまま引数長上限を避けられる。
        let mut stdin_data = String::new();
        for path in paths {
            stdin_data.push_str(&normalize_path(path));
            stdin_data.push('\0');
        }
        let args = ["add", "--pathspec-from-file=-", "--pathspec-file-nul"];
        let out = run_git_stdin(&self.repo_path, &args, &stdin_data).map_err(io_error)?;
        if !out.success {
            return Err(translate(&args, &out.stdout_string(), &out.stderr));
        }
        Ok(())
    }

    fn stage_all(&self) -> GitResult<()> {
        // Windows の CreateProcess コマンドライン上限を避けるため、status で得た
        // 全パスを列挙しない。`.` は repo_path を cwd にしているためリポジトリ全体を指す。
        // 未登録の入れ子 Git リポジトリは Git 自身が gitlink として追加してしまうため、
        // 明示的に除外する（本物の submodule は status 側で embedded_repository=false）。
        let status = self.status()?;
        let excluded: Vec<String> = status
            .unstaged
            .iter()
            .filter(|change| change.embedded_repository)
            .map(|change| format!(":(exclude){}", normalize_path(change.path.trim_end_matches('/'))))
            .collect();
        let mut args: Vec<String> = vec!["add".into(), "-A".into(), "--".into(), ".".into()];
        args.extend(excluded);
        let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
        self.run(&arg_refs)?;
        Ok(())
    }

    fn staged_size(&self) -> GitResult<u64> {
        // diff raw の new object id は index 上の blob を指す。削除（all-zero id）は除外し、
        // cat-file にまとめて渡すため、ファイル数が多くてもコマンドライン長を増やさない。
        let raw = self.run(&["diff", "--cached", "--raw", "-z", "--no-renames"])?;
        let mut object_ids = String::new();
        for record in raw.stdout.split(|byte| *byte == b'\0') {
            if !record.starts_with(b":") {
                continue;
            }
            let Some(header) = std::str::from_utf8(record).ok() else {
                continue;
            };
            let mut fields = header.split_whitespace();
            let _old_mode = fields.next();
            let _new_mode = fields.next();
            let _old_id = fields.next();
            let new_id = fields.next().unwrap_or("");
            if !new_id.is_empty() && !new_id.chars().all(|ch| ch == '0') {
                object_ids.push_str(new_id);
                object_ids.push('\n');
            }
        }
        if object_ids.is_empty() {
            return Ok(0);
        }
        let args = ["cat-file", "--batch-check=%(objectsize)"];
        let out = run_git_stdin(&self.repo_path, &args, &object_ids).map_err(io_error)?;
        if !out.success {
            return Err(translate(&args, &out.stdout_string(), &out.stderr));
        }
        Ok(out
            .stdout_string()
            .lines()
            .filter_map(|line| line.trim().parse::<u64>().ok())
            .sum())
    }

    fn staged_file_sizes(&self) -> GitResult<Vec<StagedFileSize>> {
        // `--raw -z` は header と path を NUL 区切りで交互に返す。rename は無効化して
        // 一変更につき一パスにし、index の新しい blob id をまとめて問い合わせる。
        let raw = self.run(&["diff", "--cached", "--raw", "-z", "--no-renames"])?;
        let mut records = raw.stdout.split(|byte| *byte == b'\0');
        let mut entries: Vec<(String, String)> = Vec::new();
        while let Some(header_bytes) = records.next() {
            if !header_bytes.starts_with(b":") {
                continue;
            }
            let Some(path_bytes) = records.next() else {
                break;
            };
            let Some(header) = std::str::from_utf8(header_bytes).ok() else {
                continue;
            };
            let Some(path) = std::str::from_utf8(path_bytes).ok() else {
                continue;
            };
            let new_id = header.split_whitespace().nth(3).unwrap_or("");
            if !new_id.is_empty() && !new_id.chars().all(|ch| ch == '0') {
                entries.push((path.to_string(), new_id.to_string()));
            }
        }
        if entries.is_empty() {
            return Ok(Vec::new());
        }
        let mut object_ids = String::new();
        for (_, object_id) in &entries {
            object_ids.push_str(object_id);
            object_ids.push('\n');
        }
        let args = ["cat-file", "--batch-check=%(objectsize)"];
        let out = run_git_stdin(&self.repo_path, &args, &object_ids).map_err(io_error)?;
        if !out.success {
            return Err(translate(&args, &out.stdout_string(), &out.stderr));
        }
        Ok(entries
            .into_iter()
            .zip(out.stdout_string().lines())
            .filter_map(|((path, _), size)| size.trim().parse::<u64>().ok().map(|size| StagedFileSize { path, size }))
            .collect())
    }

    fn unstage(&self, paths: &[String]) -> GitResult<()> {
        if paths.is_empty() {
            return Ok(());
        }
        let mut stdin_data = String::new();
        for path in paths {
            stdin_data.push_str(&normalize_path(path));
            stdin_data.push('\0');
        }
        let args = [
            "restore",
            "--staged",
            "--pathspec-from-file=-",
            "--pathspec-file-nul",
        ];
        let out = run_git_stdin(&self.repo_path, &args, &stdin_data).map_err(io_error)?;
        if out.success {
            return Ok(());
        }

        // 初回コミット前のリポジトリでは `git restore --staged` が使えない
        // （`fatal: could not resolve HEAD`）。戻す先の HEAD が無いため。
        // この状態でステージ済みのものはすべて「新規追加」なので、index から落とす
        // ＝`git rm --cached` が正しい unstage になる（作業ツリーのファイルは残り、
        // 未追跡に戻る）。ディレクトリを渡された場合に備えて -r を付ける。
        if is_no_commits_yet_error(&out.stderr) {
            self.run_with_pathspecs(&["rm", "--cached", "-r", "-f", "--quiet"], paths)?;
            return Ok(());
        }

        Err(translate(&args, &out.stdout_string(), &out.stderr))
    }

    fn unstage_all(&self) -> GitResult<()> {
        let args = ["restore", "--staged", "--", "."];
        let out = run_git(&self.repo_path, &args).map_err(io_error)?;
        if out.success {
            return Ok(());
        }
        if is_no_commits_yet_error(&out.stderr) {
            self.run(&["rm", "--cached", "-r", "-f", "--quiet", "--", "."])?;
            return Ok(());
        }
        Err(translate(&args, &out.stdout_string(), &out.stderr))
    }

    fn discard(&self, paths: &[String]) -> GitResult<()> {
        self.run_with_pathspecs(&["restore"], paths)
    }

    fn restore_source(&self, paths: &[String], source: &str) -> GitResult<()> {
        let source_arg = format!("--source={}", source);
        self.run_with_pathspecs(&["restore", &source_arg, "--worktree"], paths)
    }

    fn delete_untracked(&self, paths: &[String]) -> GitResult<()> {
        self.clean_in_pathspec_batches(paths)?;

        // `git clean` は `nul` 等の Windows 予約デバイス名のファイルを削除できず、
        // stderr に警告を出すだけで終了コード 0 のまま抜ける（§ Fix 2）。
        // まだ残っているものだけ、拡張長パス（`\\?\`)経由で強制削除する。
        for p in paths {
            force_remove_reserved(&self.repo_path, p);
        }
        Ok(())
    }

    fn clean_all(&self, paths: &[String]) -> GitResult<()> {
        if paths.is_empty() {
            return Ok(());
        }
        self.run_with_pathspecs(&["restore", "--staged", "--worktree"], paths)?;
        self.clean_in_pathspec_batches(paths)?;

        // delete_untracked と同様、`nul` 等の予約名は git clean で消えないため
        // まだ残っていれば拡張長パスで強制削除する。
        for p in paths {
            force_remove_reserved(&self.repo_path, p);
        }
        Ok(())
    }

    fn apply_patch(&self, patch: &str, cached: bool, reverse: bool) -> GitResult<()> {
        let mut args: Vec<&str> = vec!["apply", "--whitespace=nowarn", "--recount"];
        if cached {
            args.push("--cached");
        }
        if reverse {
            args.push("--reverse");
        }

        let out = run_git_stdin(&self.repo_path, &args, patch).map_err(io_error)?;
        if !out.success {
            return Err(translate(&args, &out.stdout_string(), &out.stderr));
        }
        Ok(())
    }

    fn commit(&self, input: &CommitInput) -> GitResult<CommitId> {
        let mut args: Vec<String> = vec!["commit".into(), "-m".into(), input.message.clone()];
        if input.amend.unwrap_or(false) {
            args.push("--amend".into());
        }
        if input.sign.unwrap_or(false) {
            args.push("-S".into());
        }
        let arg_refs: Vec<&str> = args.iter().map(|s| s.as_str()).collect();
        self.run(&arg_refs)?;
        let id = self.text(&["rev-parse", "HEAD"])?;
        Ok(id.trim().to_string())
    }

    fn resolve_ours(&self, paths: &[String]) -> GitResult<()> {
        self.run_with_pathspecs(&["checkout", "--ours"], paths)?;
        self.run_with_pathspecs(&["add"], paths)?;
        Ok(())
    }

    fn resolve_theirs(&self, paths: &[String]) -> GitResult<()> {
        self.run_with_pathspecs(&["checkout", "--theirs"], paths)?;
        self.run_with_pathspecs(&["add"], paths)?;
        Ok(())
    }

    fn recreate_conflict(&self, paths: &[String]) -> GitResult<()> {
        if paths.is_empty() {
            return Ok(());
        }
        // `checkout -m` は解決済み（マージ済み）のパスに競合ステージ／マーカーを復元する
        // （git 2.36 で動作確認済み）。
        self.run_with_pathspecs(&["checkout", "-m"], paths)
    }

    fn merge_in_progress(&self) -> GitResult<bool> {
        // 進行中マージの有無。MERGE_HEAD が存在すれば true（conflict_sides と同じ判定法）。
        // 競合が0件になってもマージ確定前は true のままなので、UI は「マーカー再生成」導線を残せる。
        let out = run_git(
            &self.repo_path,
            &["rev-parse", "--verify", "--quiet", "MERGE_HEAD"],
        )
        .map_err(io_error)?;
        Ok(out.success)
    }

    fn merge_abort(&self) -> GitResult<()> {
        // 進行中マージを中止し、マージ開始前の HEAD / index / 作業ツリーへ戻す。
        // 冪等: 中止すべきマージが無い（MERGE_HEAD 無し）ときの失敗は「既に目的の状態」
        // として成功扱いにする（merge_base / show_bytes_or_empty と同じく非ゼロ終了を緩く扱う）。
        // self.run は非ゼロで即エラーになるので run_git で success を自前判定する。
        let out = run_git(&self.repo_path, &["merge", "--abort"]).map_err(io_error)?;
        if out.success {
            return Ok(());
        }
        let e = out.stderr.to_lowercase();
        if e.contains("no merge to abort") || e.contains("merge_head missing") {
            return Ok(());
        }
        Err(translate(
            &["merge", "--abort"],
            &out.stdout_string(),
            &out.stderr,
        ))
    }

    fn conflict_sides(&self) -> GitResult<ConflictSides> {
        // ours = 現在のブランチ名。detached HEAD 等で取得できない場合は "HEAD" にフォールバック。
        let ours = match self.run(&["symbolic-ref", "--short", "HEAD"]) {
            Ok(out) if out.success => {
                let name = out
                    .stdout_string()
                    .lines()
                    .next()
                    .unwrap_or("")
                    .trim()
                    .to_string();
                if name.is_empty() {
                    "HEAD".to_string()
                } else {
                    name
                }
            }
            _ => "HEAD".to_string(),
        };

        // theirs = マージしてくる側。MERGE_HEAD の有無で分岐する。
        // `rev-parse --verify --quiet` は MERGE_HEAD が無ければ非ゼロ終了するが、これは
        // 想定内なので `merge_base`/`show_bytes_or_empty` と同様 `run_git` で success を見る。
        let verify = run_git(
            &self.repo_path,
            &["rev-parse", "--verify", "--quiet", "MERGE_HEAD"],
        )
        .map_err(io_error)?;

        let theirs = if verify.success && !verify.stdout_string().trim().is_empty() {
            // フレンドリ名を取得してクリーニングする。
            let name = run_git(
                &self.repo_path,
                &["name-rev", "--name-only", "--always", "MERGE_HEAD"],
            )
            .map_err(io_error)?;
            let cleaned = if name.success {
                clean_name_rev(name.stdout_string().lines().next().unwrap_or("").trim())
            } else {
                String::new()
            };
            if cleaned.is_empty() {
                // クリーニング後に空なら short SHA にフォールバック。
                match run_git(&self.repo_path, &["rev-parse", "--short", "MERGE_HEAD"])
                    .map_err(io_error)?
                {
                    out if out.success => {
                        let sha = out
                            .stdout_string()
                            .lines()
                            .next()
                            .unwrap_or("")
                            .trim()
                            .to_string();
                        if sha.is_empty() {
                            "相手".to_string()
                        } else {
                            sha
                        }
                    }
                    _ => "相手".to_string(),
                }
            } else {
                cleaned
            }
        } else {
            // MERGE_HEAD が無い（cherry-pick / rebase / 非マージ）→ v1 では一律 "相手"。
            "相手".to_string()
        };

        Ok(ConflictSides { ours, theirs })
    }

    fn branches(&self) -> GitResult<Vec<Branch>> {
        let fmt = format!("--format={FOR_EACH_REF_FORMAT}");
        let text = self.text(&["for-each-ref", &fmt, "refs/heads", "refs/remotes"])?;
        Ok(parse_branches(&text))
    }

    fn create_branch(&self, name: &str, from: Option<&str>) -> GitResult<()> {
        let mut args: Vec<&str> = vec!["branch", name];
        if let Some(f) = from {
            args.push(f);
        }
        self.run(&args)?;
        Ok(())
    }

    fn rename_branch(&self, old: &str, new: &str) -> GitResult<()> {
        self.run(&["branch", "-m", old, new])?;
        Ok(())
    }

    fn delete_branch(&self, name: &str, force: bool) -> GitResult<()> {
        self.run(&["branch", if force { "-D" } else { "-d" }, name])?;
        Ok(())
    }

    fn switch_branch(&self, name: &str, opts: &SwitchOptions) -> GitResult<()> {
        match opts.on_conflict {
            None => {
                self.run(&["switch", name])?;
            }
            Some(SwitchConflictPolicy::Stash) => {
                self.run(&[
                    "stash",
                    "push",
                    "-u",
                    "-m",
                    "astrolabe: auto stash before switch",
                ])?;
                self.run(&["switch", name])?;
            }
            Some(SwitchConflictPolicy::Keep) => {
                self.run(&["switch", "--merge", name])?;
            }
            Some(SwitchConflictPolicy::Discard) => {
                self.run(&["switch", "--discard-changes", name])?;
            }
        }
        Ok(())
    }

    fn fetch(&self, remote: Option<&str>) -> GitResult<()> {
        match remote {
            Some(r) => {
                self.run(&["fetch", r])?;
            }
            None => {
                self.run(&["fetch"])?;
            }
        }
        Ok(())
    }

    fn pull(&self, opts: &PullOptions) -> GitResult<()> {
        let mut args: Vec<String> = vec!["pull".into()];
        if opts.rebase.unwrap_or(false) {
            args.push("--rebase".into());
        }
        if let Some(r) = &opts.remote {
            args.push(r.clone());
        }
        let arg_refs: Vec<&str> = args.iter().map(|s| s.as_str()).collect();
        self.run(&arg_refs)?;
        Ok(())
    }

    fn push(&self, opts: &PushOptions) -> GitResult<()> {
        // upstream が未設定のブランチは素の `git push` だけでは
        // 「The current branch <b> has no upstream branch」で失敗する。
        // フロントに何も指定させず、push.autoSetupRemote=true 相当の挙動をここで再現する：
        // 現在のブランチに upstream が無ければ、自動で --set-upstream <remote> <branch> を付ける。
        if !opts.set_upstream.unwrap_or(false) && self.needs_upstream_setup() {
            if let Some(branch) = self.current_branch_name() {
                let remote = opts.remote.clone().unwrap_or_else(|| "origin".to_string());
                let mut args: Vec<String> = vec!["push".into(), "--set-upstream".into()];
                if opts.force.unwrap_or(false) {
                    args.push("--force".into());
                }
                args.push(remote);
                args.push(branch);
                let arg_refs: Vec<&str> = args.iter().map(|s| s.as_str()).collect();
                self.run(&arg_refs)?;
                return Ok(());
            }
        }

        let mut args: Vec<String> = vec!["push".into()];
        if opts.set_upstream.unwrap_or(false) {
            args.push("-u".into());
        }
        if opts.force.unwrap_or(false) {
            args.push("--force".into());
        }
        if let Some(r) = &opts.remote {
            args.push(r.clone());
        }
        let arg_refs: Vec<&str> = args.iter().map(|s| s.as_str()).collect();
        self.run(&arg_refs)?;
        Ok(())
    }

    fn push_branches(&self, branches: &[String]) -> GitResult<Vec<BranchPushResult>> {
        let mut results = Vec::with_capacity(branches.len());
        for branch in branches {
            // ブランチごとの upstream remote を優先し、未設定時だけ origin を使う。
            let configured_remote = self
                .get_config(&format!("branch.{branch}.remote"), false)?
                .filter(|remote| !remote.is_empty());
            let remote = configured_remote.clone().unwrap_or_else(|| "origin".to_string());
            // current branch でなくても push できる明示 refspec。初回 push は upstream も
            // 設定し、既存 upstream があるブランチはその設定を変更しない。
            let refspec = format!("refs/heads/{branch}:refs/heads/{branch}");
            let mut args = vec!["push"];
            if configured_remote.is_none() {
                // 初回 push は通常の `git push -u origin <branch>` と同様、以後の単独 push
                // が使えるよう upstream も設定する。
                args.push("--set-upstream");
            }
            args.push(&remote);
            args.push(&refspec);
            let result = self.run(&args);
            match result {
                Ok(_) => results.push(BranchPushResult {
                    branch: branch.clone(),
                    remote,
                    success: true,
                    message: None,
                }),
                Err(error) => results.push(BranchPushResult {
                    branch: branch.clone(),
                    remote,
                    success: false,
                    message: Some(error.message),
                }),
            }
        }
        Ok(results)
    }

    fn merge(&self, branch: &str) -> GitResult<()> {
        // `branch` を現在のブランチへマージする。競合時は `run` → `translate` が
        // 標準出力/エラーの "CONFLICT (" 等を検出して MergeConflict を返す。
        self.run(&["merge", branch])?;
        Ok(())
    }

    fn update_branch(&self, branch: &str) -> GitResult<()> {
        // upstream 未設定なら明確なエラーにする。
        let remote = match self.get_config(&format!("branch.{branch}.remote"), false)? {
            Some(r) if !r.is_empty() => r,
            _ => return Err(no_upstream_error(branch)),
        };

        // upstream の実体（"<remote>/<remote-branch>"）を取得し、リモート側の
        // ブランチ名を割り出す（ローカルブランチ名と一致しないケースに対応するため）。
        let upstream_arg = format!("{branch}@{{upstream}}");
        let upstream = self
            .text(&["rev-parse", "--abbrev-ref", &upstream_arg])
            .map_err(|_| no_upstream_error(branch))?;
        let upstream = upstream.trim();
        let prefix = format!("{remote}/");
        let remote_branch = upstream.strip_prefix(prefix.as_str()).unwrap_or(upstream);

        // 現在チェックアウト中のブランチだと `git fetch <remote> <branch>:<branch>` は
        // 「checked out されている ref への fetch」として拒否される。その場合は
        // 通常の `git pull --ff-only` にフォールバックし、非 FF なら GitError として返す。
        let current = self
            .text(&["symbolic-ref", "--short", "-q", "HEAD"])
            .map(|s| s.trim().to_string())
            .unwrap_or_default();

        if current == branch {
            self.run(&["pull", "--ff-only", &remote, remote_branch])?;
        } else {
            let refspec = format!("{remote_branch}:{branch}");
            self.run(&["fetch", &remote, &refspec])?;
        }
        Ok(())
    }

    /// リモート追跡ブランチ（例 "origin/foo"）を、対応するローカルブランチ（"foo"）へ
    /// FF-only で取り込む（checkout しない = Switch しない）。ローカルが無ければ作成される。
    /// 「複数のブランチを最新にする」でリモートを選んだときの挙動:
    ///   `git fetch <remote> <remote-branch>:<local>`（FF-only なので非 FF は git が拒否）。
    /// ローカルが現在チェックアウト中の場合は fetch が拒否されるので `pull --ff-only` に切替。
    fn fetch_remote_to_local(&self, remote_branch: &str) -> GitResult<()> {
        // "origin/foo" → remote="origin", branch="foo"。git のリモート名にスラッシュは無い前提で
        // 最初の "/" で分割する（branch 側は "feature/x" 等のスラッシュを含んでよい）。
        let (remote, branch) = match remote_branch.split_once('/') {
            Some((r, b)) if !r.is_empty() && !b.is_empty() => (r, b),
            _ => {
                return Err(GitError {
                    kind: GitErrorKind::Unknown,
                    message: format!("リモートブランチ名を解釈できません: '{remote_branch}'"),
                    raw: None,
                    actions: vec![],
                })
            }
        };
        let current = self
            .text(&["symbolic-ref", "--short", "-q", "HEAD"])
            .map(|s| s.trim().to_string())
            .unwrap_or_default();
        if current == branch {
            // 現在チェックアウト中のローカル ref へは fetch できないので pull --ff-only で更新。
            self.run(&["pull", "--ff-only", remote, branch])?;
        } else {
            let refspec = format!("{branch}:{branch}");
            self.run(&["fetch", remote, &refspec])?;
        }
        Ok(())
    }

    fn add_worktree(&self, path: &str, branch: &str) -> GitResult<()> {
        // ローカルブランチとして既に存在するか（refs/heads/<branch>）。
        let is_local_branch = self
            .run(&[
                "show-ref",
                "--verify",
                "--quiet",
                &format!("refs/heads/{branch}"),
            ])
            .is_ok();
        // フルのリモート追跡 ref がそのまま渡されたか（例 "origin/feature/x"）。
        // ローカルブランチと同名なら local を優先するため、既に is_local_branch なら見ない。
        let is_full_remote_ref = !is_local_branch
            && self
                .run(&[
                    "show-ref",
                    "--verify",
                    "--quiet",
                    &format!("refs/remotes/{branch}"),
                ])
                .is_ok();

        let args: Vec<String> = if is_full_remote_ref {
            // フルrefのまま `git worktree add <path> <ref>` すると detached HEAD になる
            // （commit-ish としてそのまま解決されてしまい DWIM が働かないため）。
            // 先頭のリモート名セグメントを落としたものをローカルブランチ名にし、
            // 明示的にそのリモートブランチを追跡させる。
            let local_name = branch.splitn(2, '/').nth(1).unwrap_or(branch);
            vec![
                "worktree".into(),
                "add".into(),
                "-b".into(),
                local_name.into(),
                "--track".into(),
                path.into(),
                branch.into(),
            ]
        } else {
            // ローカルブランチ、またはリモート名を含まない短縮名（フロントの
            // localTrackingName 済み）。後者はローカルブランチが未作成でも、
            // `git switch` と同じ DWIM が一意なリモート追跡ブランチを見つけて
            // トラッキング付きローカルブランチを自動生成する。
            vec!["worktree".into(), "add".into(), path.into(), branch.into()]
        };

        let arg_refs: Vec<&str> = args.iter().map(|s| s.as_str()).collect();
        self.run(&arg_refs)?;
        Ok(())
    }

    fn create_worktree(&self, path: &str, branch: &str) -> GitResult<()> {
        let destination = Path::new(path);
        if !destination.is_absolute() || destination.symlink_metadata().is_ok() {
            return Err(GitError {
                kind: GitErrorKind::Unknown,
                message: "作成先には、新しく作成するフォルダのフルパスを指定してください。".into(),
                raw: Some(path.into()),
                actions: vec![],
            });
        }
        self.run(&["worktree", "add", "-b", branch, "--", path, "HEAD"])?;
        Ok(())
    }

    fn remove_worktree(&self, path: &str) -> GitResult<()> {
        let requested = normalize_path_for_compare(Path::new(path));
        let worktree = self
            .worktree_list()?
            .into_iter()
            .find(|entry| normalize_path_for_compare(Path::new(&entry.path)) == requested)
            .ok_or_else(|| GitError {
                kind: GitErrorKind::Unknown,
                message: "指定した worktree が見つかりません。".into(),
                raw: Some(path.to_string()),
                actions: vec![],
            })?;
        if worktree.is_current {
            return Err(GitError {
                kind: GitErrorKind::Unknown,
                message: "現在開いている worktree は削除できません。別の worktree を開いてから実行してください。".into(),
                raw: Some(worktree.path),
                actions: vec![],
            });
        }
        if worktree.is_bare {
            return Err(GitError {
                kind: GitErrorKind::Unknown,
                message: "メインの bare worktree は削除できません。".into(),
                raw: Some(worktree.path),
                actions: vec![],
            });
        }
        self.run(&["worktree", "remove", "--force", &worktree.path])?;
        Ok(())
    }

    fn worktree_list(&self) -> GitResult<Vec<WorktreeEntry>> {
        // porcelain 形式: レコードは空行区切り。各行は "worktree <path>" / "HEAD <sha>" /
        // "branch <refname>"（detached/bare のときは代わりに "detached" / "bare" 行）/
        // "locked [<reason>]"。未知の行は無視する。先頭レコードがメイン worktree。
        let text = self.text(&["worktree", "list", "--porcelain"])?;
        // 照会先（このサービスの repo_path）と一致するエントリに is_current を立てるための基準値。
        let current_key = normalize_path_for_compare(&self.repo_path);

        let mut result: Vec<WorktreeEntry> = Vec::new();
        let mut cur: Option<WorktreeEntry> = None;

        // 1 レコード（cur）を確定して result へ push する。
        fn flush(result: &mut Vec<WorktreeEntry>, cur: Option<WorktreeEntry>, current_key: &str) {
            if let Some(mut e) = cur {
                e.is_current = normalize_path_for_compare(Path::new(&e.path)) == current_key;
                result.push(e);
            }
        }

        for line in text.lines() {
            let line = line.trim_end();
            if line.is_empty() {
                // レコード区切り: 直前のレコードを確定。
                flush(&mut result, cur.take(), &current_key);
                continue;
            }
            if let Some(path) = line.strip_prefix("worktree ") {
                // 新しいレコードの開始。念のため未 flush があれば確定してから始める。
                flush(&mut result, cur.take(), &current_key);
                cur = Some(WorktreeEntry {
                    path: path.to_string(),
                    head: None,
                    branch: None,
                    is_bare: false,
                    is_detached: false,
                    is_locked: false,
                    is_current: false,
                });
            } else if let Some(e) = cur.as_mut() {
                if let Some(sha) = line.strip_prefix("HEAD ") {
                    e.head = Some(sha.to_string());
                } else if let Some(refname) = line.strip_prefix("branch ") {
                    // refs/heads/<name> → <name> に短縮。想定外の ref はそのまま。
                    e.branch = Some(
                        refname
                            .strip_prefix("refs/heads/")
                            .unwrap_or(refname)
                            .to_string(),
                    );
                } else if line == "bare" {
                    e.is_bare = true;
                } else if line == "detached" {
                    e.is_detached = true;
                } else if line == "locked" || line.starts_with("locked ") {
                    e.is_locked = true;
                }
                // それ以外（prunable 等）の行は無視。
            }
        }
        // 末尾レコード（最後が空行で終わらない場合）を確定。
        flush(&mut result, cur.take(), &current_key);

        Ok(result)
    }

    fn reset_to(&self, commit: &str, mode: &str) -> GitResult<()> {
        let mode_flag = match mode {
            "soft" => "--soft",
            "mixed" => "--mixed",
            "hard" => "--hard",
            _ => {
                return Err(GitError {
                    kind: GitErrorKind::Unknown,
                    message: format!("不明な reset モードです: {mode}"),
                    raw: None,
                    actions: vec![],
                })
            }
        };
        self.run(&["reset", mode_flag, commit])?;
        Ok(())
    }

    fn revert_commit(&self, commit: &str) -> GitResult<()> {
        // マージコミットは -m で mainline 親を指定しないと revert できない
        // （"is a merge but no -m option was given"）。親が2つ以上なら第1親(mainline=1)
        // 基準で revert する＝そのマージで取り込まれた変更を打ち消す通常の意図。
        let parents = self.run(&["rev-list", "--parents", "-n", "1", commit])?;
        // 出力は "<sha> <parent1> [<parent2> ...]"。トークン数-1 が親の数。
        let parent_count = parents
            .stdout_string()
            .split_whitespace()
            .count()
            .saturating_sub(1);
        if parent_count > 1 {
            self.run(&["revert", "--no-edit", "-m", "1", commit])?;
        } else {
            self.run(&["revert", "--no-edit", commit])?;
        }
        Ok(())
    }

    fn cherry_pick(&self, commit: &str) -> GitResult<()> {
        self.run(&["cherry-pick", commit])?;
        Ok(())
    }

    fn checkout_commit(&self, commit: &str) -> GitResult<()> {
        // detached HEAD になる。作業ツリーが汚れていて失敗した場合は
        // `translate` が UncommittedChangesBlockSwitch を返す。
        self.run(&["checkout", commit])?;
        Ok(())
    }

    fn create_tag(&self, name: &str, target: Option<&str>) -> GitResult<()> {
        let mut args: Vec<&str> = vec!["tag", name];
        if let Some(t) = target {
            args.push(t);
        }
        self.run(&args)?;
        Ok(())
    }

    fn delete_tag(&self, name: &str) -> GitResult<()> {
        self.run(&["tag", "-d", name])?;
        Ok(())
    }

    fn merge_preview(&self, source: &str, targets: &[String]) -> GitResult<Vec<MergePreview>> {
        targets
            .iter()
            .map(|target| self.merge_preview_one(source, target))
            .collect()
    }

    fn fanout_merge(
        &self,
        source: &str,
        targets: &[String],
        push: bool,
    ) -> GitResult<Vec<FanoutResult>> {
        // 現在のブランチは1回だけ解決する（各 target のスキップ判定に使う）。
        // detached HEAD 等で取得できない場合は空文字列にし、実質「一致しない」扱いにする。
        let current = self
            .text(&["symbolic-ref", "--short", "-q", "HEAD"])
            .map(|s| s.trim().to_string())
            .unwrap_or_default();

        Ok(targets
            .iter()
            .map(|target| self.fanout_merge_one(source, target, &current, push))
            .collect())
    }

    fn tags(&self) -> GitResult<Vec<Tag>> {
        let fmt = format!("--format={TAG_FORMAT}");
        let text = self.text(&["for-each-ref", &fmt, "refs/tags"])?;
        Ok(parse_tags(&text))
    }

    fn stashes(&self) -> GitResult<Vec<Stash>> {
        let fmt = format!("--format={STASH_FORMAT}");
        let text = self.text(&["stash", "list", "-z", &fmt])?;
        Ok(parse_stashes(&text))
    }

    fn stash_create(
        &self,
        message: Option<&str>,
        include_untracked: bool,
        paths: Option<&[String]>,
    ) -> GitResult<()> {
        let mut args: Vec<String> = vec!["stash".into(), "push".into()];
        if include_untracked {
            args.push("-u".into());
        }
        if let Some(m) = message {
            if !m.is_empty() {
                args.push("-m".into());
                args.push(m.into());
            }
        }

        match paths {
            // ファイルを絞った stash。pathspec はコマンドライン引数ではなく stdin から
            // 渡す（`--pathspec-from-file=-` + `--pathspec-file-nul`、git 2.26+）。
            //
            // 引数に並べる旧実装は、対象が多いと Windows のコマンドライン長上限
            // （約 32KB）を超えて起動そのものが失敗していた。`reset --soft` 直後の
            // ような「数千ファイルが全部ステージ済み」の状態で Stash すると容易に到達する。
            // NUL 区切りにしているので、空白や日本語を含むパスもそのまま安全に渡せる。
            Some(ps) if !ps.is_empty() => {
                args.push("--pathspec-from-file=-".into());
                args.push("--pathspec-file-nul".into());
                let mut stdin_data = String::new();
                for p in ps {
                    stdin_data.push_str(&normalize_path(p));
                    stdin_data.push('\0');
                }
                let arg_refs: Vec<&str> = args.iter().map(|s| s.as_str()).collect();
                let out =
                    run_git_stdin(&self.repo_path, &arg_refs, &stdin_data).map_err(io_error)?;
                if !out.success {
                    return Err(translate(&arg_refs, &out.stdout_string(), &out.stderr));
                }
            }
            // paths を渡さない＝pathspec 無しの素の `git stash push`（全部退避）。
            // 「全部」を選んだときはフロントが paths を省略してここに来る。pathspec を
            // 使わないので、アプリが把握しているファイル一覧が何らかの理由で
            // 実際の変更集合とずれていても取りこぼしが起きない。
            _ => {
                let arg_refs: Vec<&str> = args.iter().map(|s| s.as_str()).collect();
                self.run(&arg_refs)?;
            }
        }
        Ok(())
    }

    fn stash_apply(&self, index: u32) -> GitResult<()> {
        let stash_ref = format!("stash@{{{index}}}");
        self.run(&["stash", "apply", &stash_ref])?;
        Ok(())
    }

    fn stash_pop(&self, index: u32) -> GitResult<()> {
        let stash_ref = format!("stash@{{{index}}}");
        self.run(&["stash", "pop", &stash_ref])?;
        Ok(())
    }

    fn stash_drop(&self, index: u32) -> GitResult<()> {
        let stash_ref = format!("stash@{{{index}}}");
        self.run(&["stash", "drop", &stash_ref])?;
        Ok(())
    }

    fn stash_clear(&self) -> GitResult<()> {
        // `git stash clear` は退避を全消去し、reflog も残らないため実質復元不可。
        // 確認はフロント側（ConfirmDialog）で取る。
        self.run(&["stash", "clear"])?;
        Ok(())
    }

    fn commit_count(&self, refs: Option<&[String]>) -> GitResult<u64> {
        let mut args: Vec<String> = vec!["rev-list".into(), "--count".into()];
        match refs {
            Some(rs) if !rs.is_empty() => args.extend(rs.iter().cloned()),
            _ => args.push("HEAD".into()),
        }
        let arg_refs: Vec<&str> = args.iter().map(|s| s.as_str()).collect();
        // 初回コミット前の空リポジトリでは HEAD が解決できず
        // "ambiguous argument 'HEAD': unknown revision or path not in the working tree." で失敗する。
        // これも「コミットがまだ無い」正常状態なので 0 件として緩く扱う（log と同じ判定）。
        let out = run_git(&self.repo_path, &arg_refs).map_err(io_error)?;
        if !out.success {
            if is_no_commits_yet_error(&out.stderr) {
                return Ok(0);
            }
            return Err(translate(&arg_refs, &out.stdout_string(), &out.stderr));
        }
        Ok(out.stdout_string().trim().parse::<u64>().unwrap_or(0))
    }

    fn eol_info(&self, paths: Option<&[String]>) -> GitResult<Vec<EolEntry>> {
        let mut args: Vec<String> = vec!["ls-files".into(), "--eol".into()];
        if let Some(ps) = paths {
            if !ps.is_empty() {
                args.push("--".into());
                args.extend(ps.iter().map(|p| normalize_path(p)));
            }
        }
        let arg_refs: Vec<&str> = args.iter().map(|s| s.as_str()).collect();
        let text = self.text(&arg_refs)?;
        Ok(parse_eol(&text))
    }

    fn renormalize(&self, paths: Option<&[String]>) -> GitResult<()> {
        let mut args: Vec<String> = vec!["add".into(), "--renormalize".into()];
        match paths {
            Some(ps) if !ps.is_empty() => {
                args.push("--".into());
                args.extend(ps.iter().map(|p| normalize_path(p)));
            }
            _ => args.push(".".into()),
        }
        let arg_refs: Vec<&str> = args.iter().map(|s| s.as_str()).collect();
        self.run(&arg_refs)?;
        Ok(())
    }

    fn write_file(&self, path: &str, content: &str) -> GitResult<()> {
        let p = Path::new(path);
        let full = if p.is_absolute() {
            p.to_path_buf()
        } else {
            self.repo_path.join(p)
        };

        if let Some(parent) = full.parent() {
            std::fs::create_dir_all(parent).map_err(|e| GitError {
                kind: GitErrorKind::Unknown,
                message: "ファイルを保存できませんでした（フォルダを作成できません）。".into(),
                raw: Some(e.to_string()),
                actions: vec![],
            })?;
        }

        std::fs::write(&full, content).map_err(|e| GitError {
            kind: GitErrorKind::Unknown,
            message: "ファイルを保存できませんでした。".into(),
            raw: Some(e.to_string()),
            actions: vec![],
        })
    }

    fn get_config(&self, key: &str, global: bool) -> GitResult<Option<String>> {
        let mut args: Vec<&str> = vec!["config"];
        if global {
            args.push("--global");
        }
        args.push("--get");
        args.push(key);

        // 未設定キーは exit code 1 を返すだけで異常ではないため、`self.run`（失敗時に
        // GitError へ翻訳する）ではなく `run_git` を直接呼んで non-zero を素通しする。
        let out = run_git(&self.repo_path, &args).map_err(io_error)?;
        if !out.success {
            return Ok(None);
        }
        let text = out.stdout_string();
        let trimmed = text.trim();
        if trimmed.is_empty() {
            Ok(None)
        } else {
            Ok(Some(trimmed.to_string()))
        }
    }

    fn set_config(&self, key: &str, value: &str, global: bool) -> GitResult<()> {
        let mut args: Vec<&str> = vec!["config"];
        if global {
            args.push("--global");
        }
        args.push(key);
        args.push(value);
        self.run(&args)?;
        Ok(())
    }

    fn read_config_file(&self, scope: &str) -> GitResult<ConfigFile> {
        let resolved = self.resolve_config_path(scope)?;
        let path = match resolved {
            Some(p) => p,
            None => {
                // 解決できない（例: system 設定ファイルが存在せず既定パスも不明）。
                // 存在しないファイルはエラーにせず空内容で返す（#2 仕様）。
                return Ok(ConfigFile {
                    scope: scope.to_string(),
                    path: String::new(),
                    content: String::new(),
                    writable: false,
                });
            }
        };

        let content = match std::fs::read_to_string(&path) {
            Ok(c) => c,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(),
            // ディレクトリを指してしまった等、読み取り自体が壊れているケースも
            // 空扱いに倒す（#2: 「無ければ content=""」の精神。編集自体は保存時に
            // 改めて失敗するのでここで硬エラーにする必要はない）。
            Err(_) => String::new(),
        };

        let writable = config_path_writable(scope, &path);

        Ok(ConfigFile {
            scope: scope.to_string(),
            path: path.to_string_lossy().into_owned(),
            content,
            writable,
        })
    }

    fn write_config_file(&self, scope: &str, content: &str) -> GitResult<()> {
        let resolved = self.resolve_config_path(scope)?;
        let path = resolved.ok_or_else(|| GitError {
            kind: GitErrorKind::Unknown,
            message: format!(
                "{} 設定ファイルの場所を特定できませんでした。",
                scope_label(scope)
            ),
            raw: None,
            actions: vec![],
        })?;

        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }

        std::fs::write(&path, content).map_err(|e| {
            if scope == "system" {
                GitError {
                    kind: GitErrorKind::Unknown,
                    message: "システム設定は管理者権限が必要です（書き込めませんでした）。".into(),
                    raw: Some(e.to_string()),
                    actions: vec![],
                }
            } else {
                GitError {
                    kind: GitErrorKind::Unknown,
                    message: format!(
                        "{} 設定ファイルに書き込めませんでした。",
                        scope_label(scope)
                    ),
                    raw: Some(e.to_string()),
                    actions: vec![],
                }
            }
        })
    }

    fn config_entries(&self) -> GitResult<Vec<ConfigEntry>> {
        // `--show-scope --show-origin -z`：NUL 区切りで [scope, origin, key\nvalue] の三つ組が並ぶ
        // （-z を使うのは値内の改行やパスの空白に強くするため）。scope は
        // system|global|local|worktree|command。非ゼロ終了/実行失敗は空配列で lenient に扱う。
        let out = match run_git(
            &self.repo_path,
            &["config", "--list", "--show-origin", "--show-scope", "-z"],
        ) {
            Ok(o) => o,
            Err(_) => return Ok(vec![]),
        };
        if !out.success {
            return Ok(vec![]);
        }
        let triples = parse_config_scope_z(&out.stdout);
        Ok(aggregate_config_entries(&triples))
    }

    fn remotes(&self) -> GitResult<Vec<Remote>> {
        // `git remote -v` 出力: 1リモートにつき fetch/push 各1行、"name\turl (fetch|push)"。
        let text = self.text(&["remote", "-v"])?;
        let mut result: Vec<Remote> = Vec::new();

        for line in text.lines() {
            let line = line.trim();
            if line.is_empty() {
                continue;
            }
            let mut parts = line.splitn(2, '\t');
            let name = match parts.next() {
                Some(n) if !n.is_empty() => n,
                _ => continue,
            };
            let rest = match parts.next() {
                Some(r) => r.trim(),
                None => continue,
            };
            // "<url> (fetch)" / "<url> (push)" を末尾の空白で分割。
            let (url, kind) = match rest.rfind(' ') {
                Some(idx) => (rest[..idx].trim(), rest[idx + 1..].trim()),
                None => (rest, ""),
            };
            let is_push = kind.contains("push");

            if let Some(existing) = result.iter_mut().find(|r: &&mut Remote| r.name == name) {
                if is_push && existing.url != url {
                    existing.push_url = Some(url.to_string());
                }
            } else {
                result.push(Remote {
                    name: name.to_string(),
                    url: url.to_string(),
                    push_url: None,
                });
            }
        }

        Ok(result)
    }

    fn add_remote(&self, name: &str, url: &str) -> GitResult<()> {
        self.run(&["remote", "add", name, url])?;
        Ok(())
    }

    fn remove_remote(&self, name: &str) -> GitResult<()> {
        self.run(&["remote", "remove", name])?;
        Ok(())
    }

    fn set_remote_url(&self, name: &str, url: &str) -> GitResult<()> {
        self.run(&["remote", "set-url", name, url])?;
        Ok(())
    }

    fn add_known_host(&self, host: &str) -> GitResult<()> {
        let mut cmd = std::process::Command::new("ssh-keyscan");
        cmd.arg(host);
        apply_no_window(&mut cmd);
        let output = cmd.output().map_err(|e| GitError {
            kind: GitErrorKind::Unknown,
            message: "ssh-keyscan を実行できませんでした。ssh がインストールされているか確認してください。"
                .into(),
            raw: Some(e.to_string()),
            actions: vec![],
        })?;

        let stdout = String::from_utf8_lossy(&output.stdout).into_owned();
        if !output.status.success() || stdout.trim().is_empty() {
            return Err(GitError {
                kind: GitErrorKind::Unknown,
                message: "ホストの鍵情報を取得できませんでした。ホスト名を確認してください。"
                    .into(),
                raw: Some(String::from_utf8_lossy(&output.stderr).into_owned()),
                actions: vec![],
            });
        }

        let home = std::env::var("USERPROFILE")
            .or_else(|_| std::env::var("HOME"))
            .map_err(|_| GitError {
                kind: GitErrorKind::Unknown,
                message: "ホームディレクトリを特定できませんでした。".into(),
                raw: None,
                actions: vec![],
            })?;

        let ssh_dir = Path::new(&home).join(".ssh");
        std::fs::create_dir_all(&ssh_dir).map_err(|e| GitError {
            kind: GitErrorKind::Unknown,
            message: ".ssh フォルダを作成できませんでした。".into(),
            raw: Some(e.to_string()),
            actions: vec![],
        })?;

        let known_hosts_path = ssh_dir.join("known_hosts");
        let mut file = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&known_hosts_path)
            .map_err(|e| GitError {
                kind: GitErrorKind::Unknown,
                message: "known_hosts に書き込めませんでした。".into(),
                raw: Some(e.to_string()),
                actions: vec![],
            })?;

        file.write_all(stdout.as_bytes()).map_err(|e| GitError {
            kind: GitErrorKind::Unknown,
            message: "known_hosts に書き込めませんでした。".into(),
            raw: Some(e.to_string()),
            actions: vec![],
        })?;

        Ok(())
    }

    fn ssh_keys(&self) -> GitResult<Vec<SshKey>> {
        Ok(read_ssh_keys())
    }

    fn ssh_keygen(
        &self,
        name: &str,
        key_type: &str,
        comment: Option<&str>,
        passphrase: Option<&str>,
        bits: Option<u32>,
    ) -> GitResult<()> {
        if key_type != "ed25519" && key_type != "rsa" {
            return Err(GitError {
                kind: GitErrorKind::Unknown,
                message: "鍵の種類は ed25519 か rsa を指定してください。".into(),
                raw: None,
                actions: vec![],
            });
        }

        // 名前は `~/.ssh` 直下のファイル名としてそのまま使うため、パス区切りや
        // 親ディレクトリ参照を含む値は拒否する（ディレクトリトラバーサル対策）。
        if name.is_empty() || name.contains('/') || name.contains('\\') || name.contains("..") {
            return Err(GitError {
                kind: GitErrorKind::Unknown,
                message: "鍵の名前が不正です。".into(),
                raw: None,
                actions: vec![],
            });
        }

        let ssh_dir = ssh_home_dir()?;
        std::fs::create_dir_all(&ssh_dir).map_err(|e| GitError {
            kind: GitErrorKind::Unknown,
            message: ".ssh フォルダを作成できませんでした。".into(),
            raw: Some(e.to_string()),
            actions: vec![],
        })?;

        let key_path = ssh_dir.join(name);
        let pub_path = ssh_dir.join(format!("{name}.pub"));
        // ssh-keygen は同名の鍵が既にあると対話的に上書き確認を行い、stdin を閉じている
        // 現在の呼び出し方では応答できず永久に固まる。事前にチェックして弾く。
        if key_path.exists() || pub_path.exists() {
            return Err(GitError {
                kind: GitErrorKind::Unknown,
                message: "同名の鍵が既に存在します。".into(),
                raw: None,
                actions: vec![],
            });
        }

        let mut cmd = std::process::Command::new("ssh-keygen");
        cmd.arg("-t").arg(key_type);
        if key_type == "rsa" {
            // ed25519 は鍵長固定なので bits は無視。rsa は指定が無ければ 4096
            // （多くのサーバが ≥4096 を要求するため）。
            let bits = bits.unwrap_or(4096);
            cmd.arg("-b").arg(bits.to_string());
        }
        cmd.arg("-f")
            .arg(&key_path)
            .arg("-N")
            .arg(passphrase.unwrap_or(""))
            .arg("-C")
            .arg(comment.unwrap_or(""))
            // 上記の存在チェックをすり抜けるレースや他プロンプトが発生しても、
            // stdin を持たないため即座に失敗し、絶対にハングしないようにする。
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped());
        apply_no_window(&mut cmd);

        let output = cmd.output().map_err(|e| GitError {
            kind: GitErrorKind::Unknown,
            message: "ssh-keygen を実行できませんでした。ssh がインストールされているか確認してください。"
                .into(),
            raw: Some(e.to_string()),
            actions: vec![],
        })?;

        if !output.status.success() {
            return Err(translate(
                &[],
                &String::from_utf8_lossy(&output.stdout),
                &String::from_utf8_lossy(&output.stderr),
            ));
        }

        Ok(())
    }

    fn read_ssh_config(&self) -> GitResult<String> {
        let config_path = ssh_home_dir()?.join("config");
        match std::fs::read_to_string(&config_path) {
            Ok(content) => Ok(content),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
            Err(e) => Err(GitError {
                kind: GitErrorKind::Unknown,
                message: "~/.ssh/config を読み込めませんでした。".into(),
                raw: Some(e.to_string()),
                actions: vec![],
            }),
        }
    }

    fn write_ssh_config(&self, content: &str) -> GitResult<()> {
        let ssh_dir = ssh_home_dir()?;
        std::fs::create_dir_all(&ssh_dir).map_err(|e| GitError {
            kind: GitErrorKind::Unknown,
            message: ".ssh フォルダを作成できませんでした。".into(),
            raw: Some(e.to_string()),
            actions: vec![],
        })?;

        // フロントは常に ~/.ssh/config の全文を取得・編集・送信するため、ここでは
        // 差分マージはせずファイル全体を上書きする。
        let config_path = ssh_dir.join("config");
        std::fs::write(&config_path, content).map_err(|e| GitError {
            kind: GitErrorKind::Unknown,
            message: "~/.ssh/config に書き込めませんでした。".into(),
            raw: Some(e.to_string()),
            actions: vec![],
        })?;

        // unix 系ではパーミッションを 600 に絞る（Windows には同等の概念が無いためスキップ）。
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&config_path, std::fs::Permissions::from_mode(0o600));
        }

        Ok(())
    }

    fn known_hosts_list(&self) -> GitResult<Vec<String>> {
        let known_hosts_path = ssh_home_dir()?.join("known_hosts");
        let content = match std::fs::read_to_string(&known_hosts_path) {
            Ok(c) => c,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(vec![]),
            Err(e) => {
                return Err(GitError {
                    kind: GitErrorKind::Unknown,
                    message: "~/.ssh/known_hosts を読み込めませんでした。".into(),
                    raw: Some(e.to_string()),
                    actions: vec![],
                })
            }
        };

        Ok(parse_known_hosts(&content))
    }

    /// `git config --get-regexp` で `diff.<name>.command` / `diff.<name>.textconv` を
    /// 列挙し、参照先の実行ファイルが見つからないものだけを返す。
    ///
    /// 走査は **local ＋ global スコープ限定**（`--local` / `--global` を別々に実行）。
    /// system スコープは対象にしない: Git for Windows が system の gitconfig に入れる
    /// デフォルト textconv（例 `diff.astextplain.textconv=astextplain`、git 同梱スクリプト）は
    /// 正しい前提であり、PATH 解決の取りこぼしで誤陽性になりやすいため。ユーザー/リポジトリが
    /// 後から追加した local/global の設定（git-xl の削除残骸 等）だけが検出対象。
    ///
    /// 各コマンドは一致0件で非ゼロ終了する（それが正常）ので、`merge_base`/`get_config` と
    /// 同様に非ゼロ終了は空扱いにする。両スコープの結果は key でユニオン（重複除去）する。
    fn broken_diff_drivers(&self) -> GitResult<Vec<BrokenDiffDriver>> {
        let mut result: Vec<BrokenDiffDriver> = Vec::new();
        let mut seen = HashSet::new();

        for scope in ["--local", "--global"] {
            let out = run_git(
                &self.repo_path,
                &[
                    "config",
                    scope,
                    "--get-regexp",
                    r"^diff\..*\.(command|textconv)$",
                ],
            )
            .map_err(io_error)?;
            // 一致0件（非ゼロ終了）や、そのスコープが読めない場合は黙ってスキップ。
            if !out.success {
                continue;
            }

            for line in out.stdout_string().lines() {
                let Some((key, value)) = parse_config_regexp_line(line) else {
                    continue;
                };
                if !seen.insert(key.clone()) {
                    continue; // local で既出の key は global 側では重複扱いにする。
                }
                let program = parse_program_from_value(&value);
                if program.is_empty() {
                    continue;
                }
                if program_is_missing(&program) {
                    result.push(BrokenDiffDriver { key, program });
                }
            }
        }
        Ok(result)
    }
}

/// `git config --<scope> --list --show-origin -z` の出力から最初の origin パスを取り出す（#2）。
/// フォーマットは `file:<path>` NUL `<key>` LF `<value>` NUL ... の繰り返し。
/// 先頭トークン（NUL 区切りの最初の要素）が対象ファイルの origin。
/// `file:` 以外の origin（"command line:" 等）はここでは来ない想定（--list はファイル由来のみ）。
fn parse_first_config_origin(stdout: &[u8]) -> Option<String> {
    let text = String::from_utf8_lossy(stdout);
    let first = text.split('\u{0}').next()?;
    first
        .strip_prefix("file:")
        .map(|s| s.to_string())
        .filter(|s| !s.is_empty())
}

/// `git config --list --show-origin --show-scope -z` の出力を [scope, key, value] の
/// 三つ組（出力順）に分解する（#2 有効値ビュー）。
///
/// `-z` 出力は NUL 区切りで `scope \0 origin \0 key\nvalue \0` の繰り返し。
/// つまり NUL で split すると 3 トークンごとに 1 レコードで、3 番目のトークンが
/// `key\nvalue`（value は最初の改行以降。値が無いブール系キーは改行が無く value=""）。
/// origin（`file:<path>`）はここでは使わないので捨てる。末尾の空トークンや壊れた
/// 端数グループは黙って飛ばす。
fn parse_config_scope_z(stdout: &[u8]) -> Vec<(String, String, String)> {
    let text = String::from_utf8_lossy(stdout);
    let tokens: Vec<&str> = text.split('\u{0}').collect();
    let mut out = Vec::new();
    let mut i = 0;
    while i + 2 < tokens.len() {
        let scope = tokens[i];
        // tokens[i + 1] = origin（file:path）。未使用。
        let keyval = tokens[i + 2];
        i += 3;
        if scope.is_empty() || keyval.is_empty() {
            continue;
        }
        let (key, value) = match keyval.find('\n') {
            Some(idx) => (&keyval[..idx], &keyval[idx + 1..]),
            None => (keyval, ""),
        };
        if key.is_empty() {
            continue;
        }
        out.push((scope.to_string(), key.to_string(), value.to_string()));
    }
    out
}

/// [scope, key, value] の三つ組を `ConfigEntry` へ集約する（#2 有効値ビュー）。
///
/// - キーごとに system/global/local の値を格納。worktree は local に寄せる。
///   同一 scope で複数回出た場合は最後勝ち（git の実効値と一致）。command scope は
///   （-c 相当の一時上書き。このアプリは使わない）表からは除外する。
/// - 実効値は local > global > system の優先で決定し、effective_scope も設定する。
/// - キー昇順で返す（BTreeMap）。
fn aggregate_config_entries(triples: &[(String, String, String)]) -> Vec<ConfigEntry> {
    use std::collections::BTreeMap;

    #[derive(Default)]
    struct Acc {
        system: Option<String>,
        global: Option<String>,
        local: Option<String>,
    }

    let mut map: BTreeMap<String, Acc> = BTreeMap::new();
    for (scope, key, value) in triples {
        let acc = map.entry(key.clone()).or_default();
        match scope.as_str() {
            "system" => acc.system = Some(value.clone()),
            "global" => acc.global = Some(value.clone()),
            // worktree は local 相当として寄せる。
            "local" | "worktree" => acc.local = Some(value.clone()),
            // command 等は表に出さない。
            _ => {}
        }
    }

    map.into_iter()
        .filter_map(|(key, acc)| {
            let (effective_value, effective_scope) = if let Some(v) = &acc.local {
                (v.clone(), "local")
            } else if let Some(v) = &acc.global {
                (v.clone(), "global")
            } else if let Some(v) = &acc.system {
                (v.clone(), "system")
            } else {
                // どの scope にも値が無い（command のみ等）行は表から除外する。
                return None;
            };
            Some(ConfigEntry {
                key,
                system: acc.system,
                global: acc.global,
                local: acc.local,
                effective_value,
                effective_scope: effective_scope.to_string(),
            })
        })
        .collect()
}

/// global config の既定パス（#2 read_config_file/write_config_file のフォールバック）。
/// `GIT_CONFIG_GLOBAL` を最優先、無ければホームディレクトリ（Windows は `USERPROFILE` を
/// 先に見る。ssh_home_dir() と同じ優先順）配下の `.gitconfig`。
/// ホームディレクトリすら特定できない極端なケースでは空の PathBuf を返す（呼び出し元は
/// path="" として扱う＝壊さない）。
fn global_config_default_path() -> PathBuf {
    if let Ok(p) = std::env::var("GIT_CONFIG_GLOBAL") {
        if !p.is_empty() {
            return PathBuf::from(p);
        }
    }
    match std::env::var("USERPROFILE").or_else(|_| std::env::var("HOME")) {
        Ok(home) if !home.is_empty() => Path::new(&home).join(".gitconfig"),
        _ => PathBuf::new(),
    }
}

/// 設定ファイルが書き込み可能かのベストエフォート判定（#2）。
/// - system: 常に false（Windows では管理者権限が要ることが多い安全側デフォルト。
///   ファイルの readonly 属性だけでは ACL による書き込み不可を正しく判定できないため）。
/// - local/global: 既存ファイルなら読み取り専用属性の有無で判定。未作成なら親フォルダを
///   作成できる（＝既に存在するか作成可能）ことをもって書き込み可能とみなす。
fn config_path_writable(scope: &str, path: &Path) -> bool {
    if scope == "system" {
        return false;
    }
    if path.as_os_str().is_empty() {
        return false;
    }
    match std::fs::metadata(path) {
        Ok(meta) => !meta.permissions().readonly(),
        Err(_) => match path.parent() {
            Some(parent) => std::fs::create_dir_all(parent).is_ok(),
            None => false,
        },
    }
}

/// エラーメッセージ用の日本語スコープ名（#2）。
fn scope_label(scope: &str) -> &'static str {
    match scope {
        "local" => "ローカル",
        "global" => "グローバル",
        "system" => "システム",
        _ => "",
    }
}

/// `~/.ssh` のパスを解決する（`USERPROFILE` → `HOME` の順に参照）。リポジトリ非依存。
fn ssh_home_dir() -> GitResult<PathBuf> {
    let home = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .map_err(|_| GitError {
            kind: GitErrorKind::Unknown,
            message: "ホームディレクトリを特定できませんでした。".into(),
            raw: None,
            actions: vec![],
        })?;
    Ok(Path::new(&home).join(".ssh"))
}

/// `~/.ssh/known_hosts` の内容から登録済みホスト名を抽出する（best-effort）。
///
/// 各行の最初の空白区切りフィールドがホスト指定（`host,host2` / `[host]:port` /
/// `|1|...` のハッシュ化形式のいずれか）。ハッシュ化された行（`|` で始まる）と
/// マーカー行（`@` で始まる）は列挙できないためスキップする。
/// `,` で分割し、`[host]:port` 形式は括弧を外してホスト名のみを取り出す。
/// 結果は重複排除してソートする。
fn parse_known_hosts(content: &str) -> Vec<String> {
    let mut hosts = std::collections::BTreeSet::new();

    for line in content.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('@') {
            continue;
        }

        let Some(first_field) = line.split_whitespace().next() else {
            continue;
        };
        if first_field.starts_with('|') {
            // ハッシュ化されたホスト（HashKnownHosts）は平文で列挙できない。
            continue;
        }

        for part in first_field.split(',') {
            let host = if let Some(stripped) = part.strip_prefix('[') {
                // `[host]:port` 形式 → 括弧内のホスト名だけを取り出す。
                match stripped.find(']') {
                    Some(idx) => &stripped[..idx],
                    None => part,
                }
            } else {
                part
            };
            if !host.is_empty() {
                hosts.insert(host.to_string());
            }
        }
    }

    hosts.into_iter().collect()
}

/// `~/.ssh` の `*.pub` を列挙して `SshKey` に変換する。リポジトリ非依存。
/// ホーム未特定・ディレクトリ不在・個別ファイルの読み取り失敗は握りつぶし、
/// 分かる範囲の結果を返す（このコマンドを理由に全体を失敗させない）。
fn read_ssh_keys() -> Vec<SshKey> {
    let home = match std::env::var("USERPROFILE").or_else(|_| std::env::var("HOME")) {
        Ok(h) => h,
        Err(_) => return vec![],
    };

    let ssh_dir = Path::new(&home).join(".ssh");
    let entries = match std::fs::read_dir(&ssh_dir) {
        Ok(entries) => entries,
        Err(_) => return vec![],
    };

    let mut keys = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        if path.extension().and_then(|e| e.to_str()) != Some("pub") {
            continue;
        }
        let stem = match path.file_stem().and_then(|s| s.to_str()) {
            Some(s) => s,
            None => continue,
        };
        // config.pub / known_hosts.pub 等は通常存在しないが、念のため除外。
        if matches!(stem, "config" | "known_hosts" | "authorized_keys") {
            continue;
        }

        let content = match std::fs::read_to_string(&path) {
            Ok(c) => c,
            Err(_) => continue,
        };
        let public_key = content.trim().to_string();
        if public_key.is_empty() {
            continue;
        }

        let key_type = public_key.split_whitespace().next().map(|token| {
            if token == "ssh-ed25519" {
                "ed25519".to_string()
            } else if token == "ssh-rsa" {
                "rsa".to_string()
            } else if token.starts_with("ecdsa-sha2-") {
                "ecdsa".to_string()
            } else if token == "ssh-dss" {
                "dsa".to_string()
            } else {
                token.to_string()
            }
        });

        let fingerprint = {
            let mut cmd = std::process::Command::new("ssh-keygen");
            cmd.args(["-lf"]).arg(&path);
            apply_no_window(&mut cmd);
            cmd.output()
        }
        .ok()
        .filter(|o| o.status.success())
        .and_then(|o| {
            let stdout = String::from_utf8_lossy(&o.stdout).into_owned();
            stdout
                .split_whitespace()
                .find(|tok| tok.starts_with("SHA256:"))
                .map(|tok| tok.to_string())
        });

        let private_path = ssh_dir.join(stem);
        let has_private = private_path.is_file();

        keys.push(SshKey {
            name: stem.to_string(),
            path: path.to_string_lossy().into_owned(),
            r#type: key_type,
            public_key,
            fingerprint,
            has_private,
        });
    }

    // `.pub` を持たない秘密鍵も候補にする。`ssh-keygen -y` は秘密鍵から公開鍵を
    // 導出できるので、公開鍵ファイルを手元に置いていない利用者でも登録用の値をコピーできる。
    // パスフレーズ付き鍵は stdin を閉じて即時に失敗させ、設定画面を待機状態にしない。
    let known_names: HashSet<String> = keys.iter().map(|key| key.name.clone()).collect();
    if let Ok(entries) = std::fs::read_dir(&ssh_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_file()
                || path.extension().and_then(|ext| ext.to_str()) == Some("pub")
            {
                continue;
            }
            let Some(name) = path.file_name().and_then(|name| name.to_str()) else {
                continue;
            };
            if known_names.contains(name)
                || matches!(name, "config" | "known_hosts" | "authorized_keys")
            {
                continue;
            }

            let mut cmd = std::process::Command::new("ssh-keygen");
            cmd.args(["-y", "-f"]).arg(&path).stdin(std::process::Stdio::null());
            apply_no_window(&mut cmd);
            let Ok(output) = cmd.output() else {
                continue;
            };
            if !output.status.success() {
                continue;
            }
            let public_key = String::from_utf8_lossy(&output.stdout).trim().to_string();
            if public_key.is_empty() {
                continue;
            }
            let key_type = public_key.split_whitespace().next().map(|token| match token {
                "ssh-ed25519" => "ed25519".to_string(),
                "ssh-rsa" => "rsa".to_string(),
                token if token.starts_with("ecdsa-sha2-") => "ecdsa".to_string(),
                "ssh-dss" => "dsa".to_string(),
                token => token.to_string(),
            });
            let fingerprint = {
                let mut cmd = std::process::Command::new("ssh-keygen");
                cmd.args(["-lf"]).arg(&path).stdin(std::process::Stdio::null());
                apply_no_window(&mut cmd);
                cmd.output()
            }
            .ok()
            .filter(|output| output.status.success())
            .and_then(|output| {
                String::from_utf8_lossy(&output.stdout)
                    .split_whitespace()
                    .find(|token| token.starts_with("SHA256:"))
                    .map(str::to_string)
            });
            keys.push(SshKey {
                name: name.to_string(),
                path: path.to_string_lossy().into_owned(),
                r#type: key_type,
                public_key,
                fingerprint,
                has_private: true,
            });
        }
    }

    keys.sort_by(|a, b| a.name.cmp(&b.name));
    keys
}

/// 拡張子からプレビュー用 MIME を判定する（`file_data_url` / `spreadsheet_part` 共通）。
/// 判定できない拡張子は `None`（呼び出し側で data URL 化をスキップする）。
fn mime_for_ext(ext: &str) -> Option<&'static str> {
    Some(match ext {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "svg" => "image/svg+xml",
        "ico" => "image/x-icon",
        "avif" => "image/avif",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "mov" => "video/quicktime",
        "m4v" => "video/x-m4v",
        "ogv" => "video/ogg",
        // 音声（webview の <audio> でそのまま再生できるもの）。
        "wav" => "audio/wav",
        "mp3" => "audio/mpeg",
        "ogg" | "oga" => "audio/ogg",
        "m4a" => "audio/mp4",
        "aac" => "audio/aac",
        "flac" => "audio/flac",
        "opus" => "audio/opus",
        _ => return None,
    })
}

// ── スプレッドシート(OOXML) パース（Excel差分ビューア設計.md）─────────────
// .xlsx/.xlsm は OPC（ZIP に XML パーツを収めた形式）。ここでは純粋パースのみを行い、
// blob バイトの取得（GitCli::content_bytes）とは分離してユニットテスト可能にする。

/// ZIP bomb / 異常ブック対策。圧縮後サイズではなく中央ディレクトリ上の展開後サイズで判定し、
/// 実際の XML 読み込みでも別途上限を掛ける。
const XLSX_MAX_ENTRIES: usize = 20_000;
const XLSX_MAX_ARCHIVE_BYTES: u64 = 512 * 1024 * 1024;
const XLSX_CACHE_MAX_BYTES: u64 = 2 * 1024 * 1024 * 1024;
const XLSX_MAX_TOTAL_UNCOMPRESSED_BYTES: u64 = 512 * 1024 * 1024;
const XLSX_MAX_SINGLE_ENTRY_BYTES: u64 = 256 * 1024 * 1024;
const XLSX_MAX_XML_PART_BYTES: u64 = 64 * 1024 * 1024;
const XLSX_MAX_VBA_PART_BYTES: u64 = 64 * 1024 * 1024;
const XLSX_MAX_SHEETS: usize = 1_024;
const XLSX_MAX_SHARED_STRINGS: usize = 1_000_000;
const XLSX_MAX_CELLS_PER_SHEET: usize = 1_000_000;
const XLSX_MAX_TOTAL_CELLS: usize = 2_000_000;

/// 一時ZIPキャッシュを古い順に削除し、新しい1件を加えても上限内に収まるようにする。
/// 削除対象はアプリ専用ディレクトリ直下の `.zip` / `.tmp` のみ。失敗はキャッシュミス相当で無視する。
fn prune_spreadsheet_cache(cache_dir: &Path, target_bytes: u64) {
    let Ok(entries) = std::fs::read_dir(cache_dir) else {
        return;
    };
    let mut files: Vec<(PathBuf, u64, SystemTime)> = entries
        .filter_map(Result::ok)
        .filter_map(|entry| {
            let path = entry.path();
            let extension = path.extension()?.to_str()?;
            if extension != "zip" && extension != "tmp" {
                return None;
            }
            let metadata = entry.metadata().ok()?;
            metadata.is_file().then(|| {
                (
                    path,
                    metadata.len(),
                    metadata.modified().unwrap_or(UNIX_EPOCH),
                )
            })
        })
        .collect();
    let mut total = files.iter().map(|(_, size, _)| *size).sum::<u64>();
    files.sort_by_key(|(_, _, modified)| *modified);
    for (path, size, _) in files {
        if total <= target_bytes {
            break;
        }
        if std::fs::remove_file(path).is_ok() {
            total = total.saturating_sub(size);
        }
    }
}

fn spreadsheet_archive_within_limits<R: std::io::Read + std::io::Seek>(
    zip: &mut zip::ZipArchive<R>,
) -> bool {
    zip_archive_within_limits(
        zip,
        XLSX_MAX_ENTRIES,
        XLSX_MAX_TOTAL_UNCOMPRESSED_BYTES,
        XLSX_MAX_SINGLE_ENTRY_BYTES,
    )
}

fn zip_archive_within_limits<R: std::io::Read + std::io::Seek>(
    zip: &mut zip::ZipArchive<R>,
    max_entries: usize,
    max_total_uncompressed: u64,
    max_single_entry: u64,
) -> bool {
    if zip.len() > max_entries {
        return false;
    }
    let mut total = 0_u64;
    for index in 0..zip.len() {
        let file = match zip.by_index(index) {
            Ok(file) => file,
            Err(_) => return false,
        };
        if file.size() > max_single_entry {
            return false;
        }
        total = match total.checked_add(file.size()) {
            Some(total) if total <= max_total_uncompressed => total,
            _ => return false,
        };
    }
    true
}

/// OOXML (.xlsx/.xlsm) の生バイトを正規化モデルへパースする。
/// ZIP として開けない（旧 .xls=OLE2/CFB、空、破損）場合はエラーにせず
/// `unsupported: true` のモデルを返す。
fn parse_xlsx(bytes: &[u8]) -> SpreadsheetModel {
    parse_xlsx_reader(std::io::Cursor::new(bytes))
}

fn parse_xlsx_reader<R: std::io::Read + std::io::Seek>(reader: R) -> SpreadsheetModel {
    parse_xlsx_reader_impl(reader, None).unwrap_or_else(|_| unsupported_spreadsheet())
}

fn cancelled_error() -> GitError {
    GitError {
        kind: GitErrorKind::Canceled,
        message: "処理をキャンセルしました。".into(),
        raw: None,
        actions: vec![],
    }
}

fn check_cancel(cancel: Option<&AtomicBool>) -> GitResult<()> {
    if cancel.is_some_and(|token| token.load(Ordering::Relaxed)) {
        Err(cancelled_error())
    } else {
        Ok(())
    }
}

fn parse_xlsx_reader_impl<R: std::io::Read + std::io::Seek>(
    reader: R,
    cancel: Option<&AtomicBool>,
) -> GitResult<SpreadsheetModel> {
    check_cancel(cancel)?;
    let mut zip = match zip::ZipArchive::new(reader) {
        Ok(z) => z,
        Err(_) => return Ok(unsupported_spreadsheet()),
    };
    if !spreadsheet_archive_within_limits(&mut zip) {
        return Ok(unsupported_spreadsheet());
    }
    check_cancel(cancel)?;

    let workbook_xml = match read_zip_text(&mut zip, "xl/workbook.xml") {
        Some(xml) => xml,
        None => return Ok(unsupported_spreadsheet()),
    };
    let sheet_defs = parse_workbook_sheets(&workbook_xml);
    if sheet_defs.is_empty() || sheet_defs.len() > XLSX_MAX_SHEETS {
        return Ok(unsupported_spreadsheet());
    }

    let shared_strings = read_zip_text(&mut zip, "xl/sharedStrings.xml")
        .map(|xml| parse_shared_strings_impl(&xml, cancel))
        .transpose()?
        .unwrap_or_default();
    if shared_strings.len() >= XLSX_MAX_SHARED_STRINGS {
        return Ok(unsupported_spreadsheet());
    }

    let rels = read_zip_text(&mut zip, "xl/_rels/workbook.xml.rels")
        .map(|xml| parse_workbook_rels(&xml))
        .unwrap_or_default();

    let mut sheets = Vec::with_capacity(sheet_defs.len());
    let mut drawings = Vec::new();
    let mut total_cells = 0_usize;
    for (idx, (name, rid)) in sheet_defs.into_iter().enumerate() {
        check_cancel(cancel)?;
        // rels マッピングが引けない場合のフォールバック：xl/worksheets/sheetN.xml を番号順に仮定する。
        let target = rels
            .get(&rid)
            .cloned()
            .unwrap_or_else(|| format!("worksheets/sheet{}.xml", idx + 1));
        let part_path = resolve_workbook_rel_target(&target);
        let (dimension, geometry, mut cells) = match read_zip_text(&mut zip, &part_path) {
            Some(xml) => parse_worksheet_impl(&xml, &shared_strings, cancel)?,
            None => (None, SheetGeometry::default(), Vec::new()),
        };
        if cells.len() >= XLSX_MAX_CELLS_PER_SHEET {
            return Ok(unsupported_spreadsheet());
        }
        total_cells = match total_cells.checked_add(cells.len()) {
            Some(total) if total <= XLSX_MAX_TOTAL_CELLS => total,
            _ => return Ok(unsupported_spreadsheet()),
        };
        // このシートの図形/画像アンカー（P2）。パーツ欠落・解析失敗はベストエフォートで空に落ちる
        // （sheet_index はここで確定した idx をそのままスタンプするので、sheetN の番号とはズレうる）。
        drawings.extend(extract_sheet_drawings(&mut zip, &part_path, idx as u32));
        // セルのメモ/コメント（legacy note + threaded comment）をこのシートの _rels から辿って
        // 該当セルに付与する。パーツ欠落・解析失敗はベストエフォートで「コメント無し」に落ちる。
        let comments = extract_sheet_comments(&mut zip, &part_path);
        if !comments.is_empty() {
            apply_comments(&mut cells, comments);
        }
        sheets.push(SheetModel {
            name,
            index: idx as u32,
            dimension,
            geometry,
            cells,
        });
    }

    let macros = extract_macros(&mut zip);
    let media = list_media(&mut zip);

    check_cancel(cancel)?;
    Ok(SpreadsheetModel {
        sheets,
        media,
        macros,
        drawings,
        unsupported: false,
    })
}

fn unsupported_spreadsheet() -> SpreadsheetModel {
    SpreadsheetModel {
        sheets: vec![],
        media: vec![],
        macros: vec![],
        drawings: vec![],
        unsupported: true,
    }
}

/// `xl/vbaProject.bin`（存在すれば）から VBA モジュールのソースを取り出す。
/// 通常の .xlsx（マクロ無し）ではパーツが存在せず空を返す。
/// ovba のオープン失敗・個別モジュールのデコード失敗など、途中のどんなエラーも
/// `parse_xlsx` 全体を失敗させてはならないため、ここで握りつぶし
/// 「取れた分だけ」（最悪空）を返すベストエフォートにする。
fn extract_macros<R: std::io::Read + std::io::Seek>(
    archive: &mut zip::ZipArchive<R>,
) -> Vec<MacroModule> {
    // ZipFile の借用を他の archive 呼び出しと重ねられないため、
    // 生バイトへ丸ごと読み切ってから借用を落とす。
    let vba_bytes: Vec<u8> = {
        let file = match archive.by_name("xl/vbaProject.bin") {
            Ok(f) => f,
            Err(_) => return Vec::new(),
        };
        if file.size() > XLSX_MAX_VBA_PART_BYTES {
            return Vec::new();
        }
        let mut buf = Vec::with_capacity(file.size() as usize);
        if file
            .take(XLSX_MAX_VBA_PART_BYTES + 1)
            .read_to_end(&mut buf)
            .is_err()
            || buf.len() as u64 > XLSX_MAX_VBA_PART_BYTES
        {
            return Vec::new();
        }
        buf
    };

    let project = match ovba::open_project(vba_bytes) {
        Ok(p) => p,
        Err(_) => return Vec::new(),
    };

    let mut macros = Vec::with_capacity(project.modules.len());
    for module in &project.modules {
        let name = module.name.clone();
        // code page 適用済みの復号（module_source_raw だと日本語コメントが文字化けする）。
        // 個別モジュールの失敗はスキップし、他モジュールの抽出は続行する。
        if let Ok(source) = project.module_source(&module.name) {
            macros.push(MacroModule { name, source });
        }
    }
    macros
}

/// zip 内のパーツをまるごと UTF-8 文字列として読む。存在しない/読み取れない場合は None。
fn read_zip_text<R: std::io::Read + std::io::Seek>(
    zip: &mut zip::ZipArchive<R>,
    name: &str,
) -> Option<String> {
    let file = zip.by_name(name).ok()?;
    if file.size() > XLSX_MAX_XML_PART_BYTES {
        return None;
    }
    let mut bytes = Vec::with_capacity(file.size() as usize);
    file.take(XLSX_MAX_XML_PART_BYTES + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    if bytes.len() as u64 > XLSX_MAX_XML_PART_BYTES {
        return None;
    }
    String::from_utf8(bytes).ok()
}

/// workbook.xml の rels ターゲット（例 "worksheets/sheet1.xml"）を zip 内パスへ解決する。
/// 先頭が "/" の絶対パス指定は稀だがそのまま使う。それ以外は "xl/" 配下からの相対とみなす。
fn resolve_workbook_rel_target(target: &str) -> String {
    match target.strip_prefix('/') {
        Some(stripped) => stripped.to_string(),
        None => format!("xl/{target}"),
    }
}

/// `xl/sharedStrings.xml` の `<si>` を並び順どおり文字列化する。`<r><t>...</t></r>` の
/// リッチテキストランも連結する。
/// `<rPh sb=.. eb=..><t>フリガナ</t></rPh>` は日本語ふりがな（音訓の読み仮名）注釈であり
/// セルの実値ではないため、その内部の `<t>` テキストは除外する（`<phoneticPr>` も無視）。
fn parse_shared_strings(xml: &str) -> Vec<String> {
    parse_shared_strings_impl(xml, None).unwrap_or_default()
}

/// Resolve the character/general reference events emitted separately by quick-xml 0.41.
/// Office XML commonly uses the five predefined XML entities as well as numeric references.
fn decode_xml_general_ref(reference: &quick_xml::events::BytesRef<'_>) -> Option<String> {
    if let Ok(Some(character)) = reference.resolve_char_ref() {
        return Some(character.to_string());
    }

    let name = reference.decode().ok()?;
    quick_xml::escape::resolve_predefined_entity(&name).map(str::to_owned)
}

fn parse_shared_strings_impl(xml: &str, cancel: Option<&AtomicBool>) -> GitResult<Vec<String>> {
    use quick_xml::events::Event;
    use quick_xml::Reader;

    let mut reader = Reader::from_str(xml);
    let mut result = Vec::new();
    let mut current = String::new();
    let mut in_t = false;
    let mut in_rph: u32 = 0;

    let mut event_count = 0_usize;
    loop {
        event_count += 1;
        if event_count % 1024 == 0 {
            check_cancel(cancel)?;
        }
        match reader.read_event() {
            Ok(Event::Start(e)) => {
                let local = e.local_name();
                if local.as_ref() == b"si" {
                    current.clear();
                    in_rph = 0;
                } else if local.as_ref() == b"rPh" {
                    in_rph += 1;
                } else if local.as_ref() == b"t" {
                    in_t = true;
                }
            }
            Ok(Event::Empty(e)) => {
                if e.local_name().as_ref() == b"si" {
                    // 空の <si/>（テキスト無し）でも順序を維持するため空文字を積む。
                    if result.len() >= XLSX_MAX_SHARED_STRINGS {
                        break;
                    }
                    result.push(String::new());
                }
            }
            Ok(Event::Text(t)) => {
                if in_t && in_rph == 0 {
                    if let Ok(decoded) = t.decode() {
                        if let Ok(text) = quick_xml::escape::unescape(&decoded) {
                            current.push_str(&text);
                        }
                    }
                }
            }
            Ok(Event::GeneralRef(reference)) => {
                if in_t && in_rph == 0 {
                    if let Some(text) = decode_xml_general_ref(&reference) {
                        current.push_str(&text);
                    }
                }
            }
            Ok(Event::End(e)) => {
                let local = e.local_name();
                if local.as_ref() == b"t" {
                    in_t = false;
                } else if local.as_ref() == b"rPh" {
                    in_rph = in_rph.saturating_sub(1);
                } else if local.as_ref() == b"si" {
                    if result.len() >= XLSX_MAX_SHARED_STRINGS {
                        break;
                    }
                    result.push(std::mem::take(&mut current));
                }
            }
            Ok(Event::Eof) => break,
            Err(_) => break,
            _ => {}
        }
    }

    check_cancel(cancel)?;
    Ok(result)
}

/// `xl/workbook.xml` の `<sheets><sheet name= r:id=></sheets>` をブック内の並び順どおり
/// `(name, r:id)` として返す。
fn parse_workbook_sheets(xml: &str) -> Vec<(String, String)> {
    use quick_xml::events::Event;
    use quick_xml::Reader;

    let mut reader = Reader::from_str(xml);
    let mut sheets = Vec::new();

    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) | Ok(Event::Empty(e)) => {
                if e.local_name().as_ref() == b"sheet" {
                    let mut name = String::new();
                    let mut rid = String::new();
                    for attr in e.attributes().flatten() {
                        match attr.key.as_ref() {
                            b"name" => {
                                name = attr.unescape_value().unwrap_or_default().into_owned()
                            }
                            b"r:id" => rid = attr.unescape_value().unwrap_or_default().into_owned(),
                            _ => {}
                        }
                    }
                    if !rid.is_empty() {
                        sheets.push((name, rid));
                    }
                }
            }
            Ok(Event::Eof) => break,
            Err(_) => break,
            _ => {}
        }
    }

    sheets
}

/// `xl/_rels/workbook.xml.rels` の `Id -> Target` 対応表。
fn parse_workbook_rels(xml: &str) -> std::collections::HashMap<String, String> {
    use quick_xml::events::Event;
    use quick_xml::Reader;

    let mut reader = Reader::from_str(xml);
    let mut map = std::collections::HashMap::new();

    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) | Ok(Event::Empty(e)) => {
                if e.local_name().as_ref() == b"Relationship" {
                    let mut id = String::new();
                    let mut target = String::new();
                    for attr in e.attributes().flatten() {
                        match attr.key.as_ref() {
                            b"Id" => id = attr.unescape_value().unwrap_or_default().into_owned(),
                            b"Target" => {
                                target = attr.unescape_value().unwrap_or_default().into_owned()
                            }
                            _ => {}
                        }
                    }
                    if !id.is_empty() {
                        map.insert(id, target);
                    }
                }
            }
            Ok(Event::Eof) => break,
            Err(_) => break,
            _ => {}
        }
    }

    map
}

/// A1 形式のアドレス（例 "B5"）を 1-based `(row, col)` に変換する。
/// 解釈できない場合は 0 を返す（呼び出し側で捨てずにそのまま addr は保持する）。
fn a1_to_rowcol(addr: &str) -> (u32, u32) {
    let mut col: u32 = 0;
    let mut split_at = 0;
    for (i, c) in addr.char_indices() {
        if c.is_ascii_alphabetic() {
            col = col * 26 + (c.to_ascii_uppercase() as u32 - 'A' as u32 + 1);
            split_at = i + c.len_utf8();
        } else {
            break;
        }
    }
    let row: u32 = addr[split_at..].parse().unwrap_or(0);
    (row, col)
}

/// ワークシート XML を舐めている間、どのテキストコンテナに文字を溜めているか。
#[derive(Clone, Copy, PartialEq, Eq)]
enum CellTextTarget {
    None,
    Formula,
    Value,
    InlineText,
}

/// 1 ワークシート分の XML から dimension とセル一覧をパースする状態機械。
/// `<c r=.. t=..><f>..</f><v>..</v></c>` / `<c t="inlineStr"><is><t>..</t></is></c>` の
/// ネストをイベント駆動で追う。
struct WorksheetParser<'a> {
    shared: &'a [String],
    dimension: Option<String>,
    /// 行高・列幅（図形の実寸計算用）。
    geometry: SheetGeometry,
    cells: Vec<CellModel>,
    in_cell: bool,
    cell_addr: String,
    cell_type: Option<String>,
    cell_formula: Option<String>,
    cell_value: Option<String>,
    cell_inline: Option<String>,
    in_is: bool,
    in_rph: u32,
    target: CellTextTarget,
    text_buf: String,
}

impl<'a> WorksheetParser<'a> {
    fn new(shared: &'a [String]) -> Self {
        Self {
            shared,
            dimension: None,
            geometry: SheetGeometry::default(),
            cells: Vec::new(),
            in_cell: false,
            cell_addr: String::new(),
            cell_type: None,
            cell_formula: None,
            cell_value: None,
            cell_inline: None,
            in_is: false,
            in_rph: 0,
            target: CellTextTarget::None,
            text_buf: String::new(),
        }
    }

    fn on_open(&mut self, e: &quick_xml::events::BytesStart) {
        let local = e.local_name();
        match local.as_ref() {
            b"dimension" => {
                for attr in e.attributes().flatten() {
                    if attr.key.as_ref() == b"ref" {
                        self.dimension = attr.unescape_value().ok().map(|c| c.into_owned());
                    }
                }
            }
            // 既定の行高（ポイント）/ 列幅（文字幅単位）。
            b"sheetFormatPr" => {
                for attr in e.attributes().flatten() {
                    let v = attr
                        .unescape_value()
                        .ok()
                        .and_then(|s| s.parse::<f64>().ok());
                    match attr.key.as_ref() {
                        b"defaultRowHeight" => self.geometry.default_row_height = v,
                        b"defaultColWidth" => self.geometry.default_col_width = v,
                        _ => {}
                    }
                }
            }
            // 列幅の指定。min..=max（1 始まり）に width を適用する。
            b"col" => {
                let mut min = None;
                let mut max = None;
                let mut width = None;
                for attr in e.attributes().flatten() {
                    let raw = attr.unescape_value().unwrap_or_default();
                    match attr.key.as_ref() {
                        b"min" => min = raw.parse::<u32>().ok(),
                        b"max" => max = raw.parse::<u32>().ok(),
                        b"width" => width = raw.parse::<f64>().ok(),
                        _ => {}
                    }
                }
                if let (Some(min), Some(max), Some(width)) = (min, max, width) {
                    // max が min より小さい壊れた指定は捨てる。
                    if max >= min {
                        self.geometry
                            .col_widths
                            .push(ColWidthSpan { min, max, width });
                    }
                }
            }
            // 行高の指定（ht がある行だけ。無い行は既定値を使う）。
            b"row" => {
                let mut row = None;
                let mut ht = None;
                for attr in e.attributes().flatten() {
                    let raw = attr.unescape_value().unwrap_or_default();
                    match attr.key.as_ref() {
                        b"r" => row = raw.parse::<u32>().ok(),
                        b"ht" => ht = raw.parse::<f64>().ok(),
                        _ => {}
                    }
                }
                if let (Some(row), Some(height)) = (row, ht) {
                    self.geometry
                        .row_heights
                        .push(RowHeightSpec { row, height });
                }
            }
            b"c" => {
                self.in_cell = true;
                self.cell_addr.clear();
                self.cell_type = None;
                self.cell_formula = None;
                self.cell_value = None;
                self.cell_inline = None;
                for attr in e.attributes().flatten() {
                    match attr.key.as_ref() {
                        b"r" => {
                            self.cell_addr = attr.unescape_value().unwrap_or_default().into_owned()
                        }
                        b"t" => {
                            self.cell_type =
                                Some(attr.unescape_value().unwrap_or_default().into_owned())
                        }
                        _ => {}
                    }
                }
            }
            b"f" => {
                self.target = CellTextTarget::Formula;
                self.text_buf.clear();
            }
            b"v" => {
                self.target = CellTextTarget::Value;
                self.text_buf.clear();
            }
            b"is" => {
                self.in_is = true;
                self.in_rph = 0;
            }
            b"rPh" => {
                self.in_rph += 1;
            }
            // <rPh><t>フリガナ</t></rPh> はふりがな注釈であり実値ではないため、
            // in_rph > 0（<rPh> の内側）の間は <t> をテキスト収集対象にしない。
            b"t" if self.in_is && self.in_rph == 0 => {
                self.target = CellTextTarget::InlineText;
                self.text_buf.clear();
            }
            _ => {}
        }
    }

    fn on_text(&mut self, text: &str) {
        if self.target != CellTextTarget::None {
            self.text_buf.push_str(text);
        }
    }

    fn on_close(&mut self, local_name: &[u8]) {
        match local_name {
            b"f" => {
                // 空（自己終了含む）なら None のまま：共有数式のフォロワー行を数式なし扱いにする。
                if !self.text_buf.is_empty() {
                    self.cell_formula = Some(std::mem::take(&mut self.text_buf));
                }
                self.target = CellTextTarget::None;
            }
            b"v" => {
                self.cell_value = Some(std::mem::take(&mut self.text_buf));
                self.target = CellTextTarget::None;
            }
            b"t" if self.in_is && self.in_rph == 0 => {
                // インライン文字列（<is>）もリッチテキストラン `<r><t>` を複数持ちうる。
                // ここで代入（上書き）すると最後のランしか残らず、先頭以外が欠落するので、
                // 既存バッファへ追記して同じ <is> 内の全ランを連結する。
                let piece = std::mem::take(&mut self.text_buf);
                match self.cell_inline.as_mut() {
                    Some(existing) => existing.push_str(&piece),
                    None => self.cell_inline = Some(piece),
                }
                self.target = CellTextTarget::None;
            }
            b"rPh" => {
                self.in_rph = self.in_rph.saturating_sub(1);
            }
            b"is" => {
                self.in_is = false;
            }
            b"c" => {
                if self.in_cell {
                    self.finish_cell();
                }
                self.in_cell = false;
            }
            _ => {}
        }
    }

    fn finish_cell(&mut self) {
        if self.cell_addr.is_empty() || self.cells.len() >= XLSX_MAX_CELLS_PER_SHEET {
            return;
        }
        let has_formula = self.cell_formula.is_some();

        let (value, kind) = match self.cell_type.as_deref() {
            Some("s") => {
                let idx = self
                    .cell_value
                    .as_deref()
                    .unwrap_or("")
                    .trim()
                    .parse::<usize>()
                    .ok();
                let s = idx
                    .and_then(|i| self.shared.get(i))
                    .cloned()
                    .unwrap_or_default();
                (s, CellKind::String)
            }
            Some("str") => (
                self.cell_value.clone().unwrap_or_default(),
                CellKind::String,
            ),
            Some("inlineStr") => (
                self.cell_inline.clone().unwrap_or_default(),
                CellKind::String,
            ),
            Some("b") => {
                let raw = self.cell_value.as_deref().unwrap_or("").trim();
                (
                    if raw == "1" {
                        "TRUE".to_string()
                    } else {
                        "FALSE".to_string()
                    },
                    CellKind::Bool,
                )
            }
            Some("e") => (self.cell_value.clone().unwrap_or_default(), CellKind::Error),
            // "n" または type 属性なし：数値。日付判定は styles.xml が要るため P0 では対象外。
            _ => (
                self.cell_value.clone().unwrap_or_default(),
                CellKind::Number,
            ),
        };

        // 値も数式も無いセルは疎モデルとして積まない。
        if value.is_empty() && !has_formula {
            return;
        }

        let (row, col) = a1_to_rowcol(&self.cell_addr);
        self.cells.push(CellModel {
            addr: self.cell_addr.clone(),
            row,
            col,
            value,
            formula: self.cell_formula.clone(),
            kind,
            comment: None,
        });
    }
}

/// 1 ワークシート XML から `dimension` とセル一覧をパースする。
fn parse_worksheet(
    xml: &str,
    shared: &[String],
) -> (Option<String>, SheetGeometry, Vec<CellModel>) {
    parse_worksheet_impl(xml, shared, None)
        .unwrap_or_else(|_| (None, SheetGeometry::default(), Vec::new()))
}

fn parse_worksheet_impl(
    xml: &str,
    shared: &[String],
    cancel: Option<&AtomicBool>,
) -> GitResult<(Option<String>, SheetGeometry, Vec<CellModel>)> {
    use quick_xml::events::Event;
    use quick_xml::Reader;

    let mut reader = Reader::from_str(xml);
    let mut state = WorksheetParser::new(shared);

    let mut event_count = 0_usize;
    loop {
        event_count += 1;
        if event_count % 1024 == 0 {
            check_cancel(cancel)?;
        }
        match reader.read_event() {
            Ok(Event::Start(e)) => {
                state.on_open(&e);
            }
            Ok(Event::Empty(e)) => {
                state.on_open(&e);
                let local = e.local_name().as_ref().to_vec();
                state.on_close(&local);
            }
            Ok(Event::End(e)) => {
                let local = e.local_name();
                state.on_close(local.as_ref());
            }
            Ok(Event::Text(t)) => {
                if let Ok(decoded) = t.decode() {
                    if let Ok(text) = quick_xml::escape::unescape(&decoded) {
                        state.on_text(&text);
                    }
                }
            }
            Ok(Event::GeneralRef(reference)) => {
                if let Some(text) = decode_xml_general_ref(&reference) {
                    state.on_text(&text);
                }
            }
            Ok(Event::Eof) => break,
            Err(_) => break,
            _ => {}
        }
    }

    check_cancel(cancel)?;
    Ok((state.dimension, state.geometry, state.cells))
}

// ── 図形/画像（xl/media, xl/drawings）(P2) ──────────────────────────────
// media は zip 内 xl/media/* の目録、drawings は各シートの _rels 経由で辿った
// drawingN.xml を pic(画像) / sp(図形・テキストボックス) のアンカーへ正規化する。
// どちらもベストエフォート：パーツ欠落・XML 解析失敗は空/部分結果に落とし、
// `parse_xlsx` 全体を失敗させない（extract_macros と同じ方針）。

/// 拡張子から `xl/media/*` の MIME を判定する。`mime_for_ext`（プレビュー用途、
/// 対応拡張子が限定的）とは別表：EMF/WMF/TIFF 等、埋め込みメディアに出現しうる
/// 形式も広めにカバーし、不明拡張子は `application/octet-stream` に倒す
/// （メディア目録は「何が embed されているか」を欠かさず一覧できることを優先する）。
fn mime_for_media_ext(name: &str) -> String {
    let ext = name.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "svg" => "image/svg+xml",
        "emf" => "image/x-emf",
        "wmf" => "image/x-wmf",
        "tiff" | "tif" => "image/tiff",
        _ => "application/octet-stream",
    }
    .to_string()
}

/// `xl/media/*` パーツを目録化する。名前昇順で安定させる。
fn list_media<R: std::io::Read + std::io::Seek>(zip: &mut zip::ZipArchive<R>) -> Vec<MediaEntry> {
    let mut out = Vec::new();
    for i in 0..zip.len() {
        let file = match zip.by_index(i) {
            Ok(f) => f,
            Err(_) => continue,
        };
        // zip 9 fallibly decodes entry names; skip malformed names rather than exposing them.
        let Ok(name) = file.name() else {
            continue;
        };
        let name = name.into_owned();
        if name.starts_with("xl/media/") && !file.is_dir() {
            out.push(MediaEntry {
                mime: mime_for_media_ext(&name),
                size: file.size(),
                name,
            });
        }
    }
    out.sort_by(|a, b| a.name.cmp(&b.name));
    out
}

/// 相対 OPC ターゲット（例 "../media/image1.png"）を、それを含む `.rels` パーツが
/// 説明する対象パーツのディレクトリ（`base_dir`、例 "xl/drawings"）を起点に正規化する。
/// 絶対パス（"/xl/..."）はそのまま（先頭の "/" だけ落として）使う。
fn resolve_opc_target(base_dir: &str, target: &str) -> String {
    if let Some(rest) = target.strip_prefix('/') {
        return rest.to_string();
    }
    let mut parts: Vec<&str> = base_dir.split('/').filter(|s| !s.is_empty()).collect();
    for seg in target.split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            other => parts.push(other),
        }
    }
    parts.join("/")
}

/// `xdr:from`/`xdr:to`/`a:t` のうち、いま文字を溜めているのはどれか。
#[derive(Clone, Copy, PartialEq, Eq)]
enum DrawingTextTarget {
    None,
    FromCol,
    FromRow,
    FromColOff,
    FromRowOff,
    ToCol,
    ToRow,
    ToColOff,
    ToRowOff,
    ShapeText,
}

/// 1 drawing パーツ（`xl/drawings/drawingN.xml`）を舐めてアンカーを積む状態機械。
/// `xdr:twoCellAnchor`/`xdr:oneCellAnchor` 単位でリセットし、`xdr:from`/`xdr:to` の
/// col/row、`xdr:pic` 配下 `a:blip[r:embed]`（→ メディア解決）、`xdr:sp` 配下の
/// `a:t`（テキストボックス文字列の連結）を拾う。
struct DrawingXmlParser<'a> {
    sheet_index: u32,
    rid_to_media: &'a std::collections::HashMap<String, String>,
    drawing_dir: &'a str,
    anchors: Vec<DrawingAnchor>,

    in_anchor: bool,
    in_from: bool,
    in_to: bool,
    found_pic: bool,
    found_sp: bool,
    from_row: Option<i64>,
    from_col: Option<i64>,
    to_row: Option<i64>,
    to_col: Option<i64>,
    /// セル内オフセットと oneCellAnchor の実寸（EMU）。図形の位置/大きさの再現に必要。
    from_col_off: Option<i64>,
    from_row_off: Option<i64>,
    to_col_off: Option<i64>,
    to_row_off: Option<i64>,
    ext_cx: Option<i64>,
    ext_cy: Option<i64>,
    rid: Option<String>,
    shape_text: String,
    target: DrawingTextTarget,
    text_buf: String,
}

impl<'a> DrawingXmlParser<'a> {
    fn new(
        sheet_index: u32,
        rid_to_media: &'a std::collections::HashMap<String, String>,
        drawing_dir: &'a str,
    ) -> Self {
        Self {
            sheet_index,
            rid_to_media,
            drawing_dir,
            anchors: Vec::new(),
            in_anchor: false,
            in_from: false,
            in_to: false,
            found_pic: false,
            found_sp: false,
            from_row: None,
            from_col: None,
            to_row: None,
            to_col: None,
            from_col_off: None,
            from_row_off: None,
            to_col_off: None,
            to_row_off: None,
            ext_cx: None,
            ext_cy: None,
            rid: None,
            shape_text: String::new(),
            target: DrawingTextTarget::None,
            text_buf: String::new(),
        }
    }

    fn on_open(&mut self, e: &quick_xml::events::BytesStart) {
        let local = e.local_name();
        match local.as_ref() {
            b"twoCellAnchor" | b"oneCellAnchor" => {
                self.in_anchor = true;
                self.in_from = false;
                self.in_to = false;
                self.found_pic = false;
                self.found_sp = false;
                self.from_row = None;
                self.from_col = None;
                self.to_row = None;
                self.to_col = None;
                self.from_col_off = None;
                self.from_row_off = None;
                self.to_col_off = None;
                self.to_row_off = None;
                self.ext_cx = None;
                self.ext_cy = None;
                self.rid = None;
                self.shape_text.clear();
                self.target = DrawingTextTarget::None;
                self.text_buf.clear();
            }
            b"from" if self.in_anchor => self.in_from = true,
            b"to" if self.in_anchor => self.in_to = true,
            b"col" if self.in_from => {
                self.target = DrawingTextTarget::FromCol;
                self.text_buf.clear();
            }
            b"row" if self.in_from => {
                self.target = DrawingTextTarget::FromRow;
                self.text_buf.clear();
            }
            b"col" if self.in_to => {
                self.target = DrawingTextTarget::ToCol;
                self.text_buf.clear();
            }
            b"row" if self.in_to => {
                self.target = DrawingTextTarget::ToRow;
                self.text_buf.clear();
            }
            b"colOff" if self.in_from => {
                self.target = DrawingTextTarget::FromColOff;
                self.text_buf.clear();
            }
            b"rowOff" if self.in_from => {
                self.target = DrawingTextTarget::FromRowOff;
                self.text_buf.clear();
            }
            b"colOff" if self.in_to => {
                self.target = DrawingTextTarget::ToColOff;
                self.text_buf.clear();
            }
            b"rowOff" if self.in_to => {
                self.target = DrawingTextTarget::ToRowOff;
                self.text_buf.clear();
            }
            // oneCellAnchor / absoluteAnchor の実寸（EMU）。to セルが無いアンカーの
            // 大きさはこれだけが情報源になる。
            b"ext" if self.in_anchor => {
                for attr in e.attributes().flatten() {
                    let v = attr
                        .unescape_value()
                        .ok()
                        .and_then(|s| s.parse::<i64>().ok());
                    match attr.key.as_ref() {
                        b"cx" => self.ext_cx = v,
                        b"cy" => self.ext_cy = v,
                        _ => {}
                    }
                }
            }
            b"pic" if self.in_anchor => self.found_pic = true,
            b"sp" if self.in_anchor => self.found_sp = true,
            b"t" if self.found_sp => {
                self.target = DrawingTextTarget::ShapeText;
                self.text_buf.clear();
            }
            b"blip" => {
                for attr in e.attributes().flatten() {
                    if attr.key.as_ref() == b"r:embed" {
                        self.rid = attr.unescape_value().ok().map(|c| c.into_owned());
                    }
                }
            }
            _ => {}
        }
    }

    fn on_text(&mut self, text: &str) {
        if self.target != DrawingTextTarget::None {
            self.text_buf.push_str(text);
        }
    }

    fn on_close(&mut self, local: &[u8]) {
        match local {
            b"col" | b"row" | b"colOff" | b"rowOff" => {
                if let Ok(val) = self.text_buf.trim().parse::<i64>() {
                    match self.target {
                        DrawingTextTarget::FromCol => self.from_col = Some(val),
                        DrawingTextTarget::FromRow => self.from_row = Some(val),
                        DrawingTextTarget::ToCol => self.to_col = Some(val),
                        DrawingTextTarget::ToRow => self.to_row = Some(val),
                        DrawingTextTarget::FromColOff => self.from_col_off = Some(val),
                        DrawingTextTarget::FromRowOff => self.from_row_off = Some(val),
                        DrawingTextTarget::ToColOff => self.to_col_off = Some(val),
                        DrawingTextTarget::ToRowOff => self.to_row_off = Some(val),
                        _ => {}
                    }
                }
                self.target = DrawingTextTarget::None;
                self.text_buf.clear();
            }
            b"t" if self.target == DrawingTextTarget::ShapeText => {
                self.shape_text.push_str(&self.text_buf);
                self.target = DrawingTextTarget::None;
                self.text_buf.clear();
            }
            b"from" => self.in_from = false,
            b"to" => self.in_to = false,
            b"twoCellAnchor" | b"oneCellAnchor" => {
                if let (Some(fr), Some(fc)) = (self.from_row, self.from_col) {
                    let to_row = self.to_row.map(|v| v.max(0) as u32);
                    let to_col = self.to_col.map(|v| v.max(0) as u32);
                    if self.found_pic {
                        let media_name = self
                            .rid
                            .as_ref()
                            .and_then(|r| self.rid_to_media.get(r))
                            .map(|target| resolve_opc_target(self.drawing_dir, target));
                        self.anchors.push(DrawingAnchor {
                            sheet_index: self.sheet_index,
                            kind: DrawingKind::Image,
                            media_name,
                            text: None,
                            from_row: fr.max(0) as u32,
                            from_col: fc.max(0) as u32,
                            to_row,
                            to_col,
                            from_col_off: self.from_col_off,
                            from_row_off: self.from_row_off,
                            to_col_off: self.to_col_off,
                            to_row_off: self.to_row_off,
                            ext_cx: self.ext_cx,
                            ext_cy: self.ext_cy,
                        });
                    } else if self.found_sp {
                        self.anchors.push(DrawingAnchor {
                            sheet_index: self.sheet_index,
                            kind: DrawingKind::Shape,
                            media_name: None,
                            text: Some(std::mem::take(&mut self.shape_text)),
                            from_row: fr.max(0) as u32,
                            from_col: fc.max(0) as u32,
                            to_row,
                            to_col,
                            from_col_off: self.from_col_off,
                            from_row_off: self.from_row_off,
                            to_col_off: self.to_col_off,
                            to_row_off: self.to_row_off,
                            ext_cx: self.ext_cx,
                            ext_cy: self.ext_cy,
                        });
                    }
                }
                self.in_anchor = false;
            }
            _ => {}
        }
    }
}

/// `xl/drawings/drawingN.xml` を 1 パーツ分パースし、`sheet_index` を刻印した
/// アンカー一覧を返す。`rid_to_media`（drawingN.xml.rels の Id→Target）と
/// `drawing_dir`（通常 "xl/drawings"、OPC 相対解決の起点）は呼び出し側で用意する。
fn parse_drawing_xml(
    xml: &str,
    rid_to_media: &std::collections::HashMap<String, String>,
    drawing_dir: &str,
    sheet_index: u32,
) -> Vec<DrawingAnchor> {
    use quick_xml::events::Event;
    use quick_xml::Reader;

    let mut reader = Reader::from_str(xml);
    let mut state = DrawingXmlParser::new(sheet_index, rid_to_media, drawing_dir);

    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) => {
                state.on_open(&e);
            }
            Ok(Event::Empty(e)) => {
                state.on_open(&e);
                let local = e.local_name().as_ref().to_vec();
                state.on_close(&local);
            }
            Ok(Event::End(e)) => {
                let local = e.local_name();
                state.on_close(local.as_ref());
            }
            Ok(Event::Text(t)) => {
                if let Ok(decoded) = t.decode() {
                    if let Ok(text) = quick_xml::escape::unescape(&decoded) {
                        state.on_text(&text);
                    }
                }
            }
            Ok(Event::GeneralRef(reference)) => {
                if let Some(text) = decode_xml_general_ref(&reference) {
                    state.on_text(&text);
                }
            }
            Ok(Event::Eof) => break,
            Err(_) => break,
            _ => {}
        }
    }

    state.anchors
}

/// 1 ワークシート（`worksheet_part`、例 "xl/worksheets/sheet3.xml"）の
/// `_rels` を辿って drawing パーツを見つけ、そのアンカーを `sheet_index` 付きで返す。
/// シートに drawing が無い/rels が無い/drawing 解析失敗はすべて空 Vec に落ちる
/// （ベストエフォート。呼び出し元の `parse_xlsx` を失敗させない）。
fn extract_sheet_drawings<R: std::io::Read + std::io::Seek>(
    zip: &mut zip::ZipArchive<R>,
    worksheet_part: &str,
    sheet_index: u32,
) -> Vec<DrawingAnchor> {
    let (ws_dir, ws_file) = worksheet_part
        .rsplit_once('/')
        .unwrap_or(("", worksheet_part));
    let sheet_rels_path = format!("{ws_dir}/_rels/{ws_file}.rels");
    let sheet_rels_xml = match read_zip_text(zip, &sheet_rels_path) {
        Some(xml) => xml,
        None => return Vec::new(),
    };
    let sheet_rels = parse_workbook_rels(&sheet_rels_xml);
    // 素の Target 部分一致だと `vmlDrawing1.vml`（コメント等の legacy VML drawing、
    // xl/drawings/ に同居する）が "drawing" を含んでしまい誤って拾われる。
    // 実体は "drawingN.xml"（DrawingML）だけを対象にする。
    let drawing_target = match sheet_rels.values().find(|t| {
        let file = t.rsplit('/').next().unwrap_or(t.as_str());
        file.starts_with("drawing") && file.ends_with(".xml")
    }) {
        Some(t) => t.clone(),
        None => return Vec::new(),
    };
    let drawing_part = resolve_opc_target(ws_dir, &drawing_target);

    let drawing_xml = match read_zip_text(zip, &drawing_part) {
        Some(xml) => xml,
        None => return Vec::new(),
    };

    let (d_dir, d_file) = drawing_part
        .rsplit_once('/')
        .unwrap_or(("", drawing_part.as_str()));
    let drawing_rels_path = format!("{d_dir}/_rels/{d_file}.rels");
    let rid_to_media = read_zip_text(zip, &drawing_rels_path)
        .map(|xml| parse_workbook_rels(&xml))
        .unwrap_or_default();

    parse_drawing_xml(&drawing_xml, &rid_to_media, d_dir, sheet_index)
}

// ── セルのメモ/コメント（legacy note + threaded comment）────────────────
// legacy note は `xl/comments<N>.xml`、モダンな threaded comment は
// `xl/threadedComments/threadedComment<N>.xml` に入り、どちらも当該シートの
// `_rels/sheetN.xml.rels` 経由でリンクされる（Relationship の Type で見分ける）。
// モダンな Excel は threaded comment を追加すると後方互換のため legacy パーツにも
// 同じセルの分を書き出すことがあるため、同一アドレスは threaded の内容を優先する
// （情報量が多い方を採用）。パーツ欠落・解析失敗はすべてベストエフォートで
// 「コメント無し」に落ち、`parse_xlsx` 全体は失敗させない。

/// `_rels/*.rels` の `Id -> (Type, Target)` 対応表。`parse_workbook_rels` は Target のみ
/// 返すため、Type で絞り込みたいコメント探索用に別途持つ。
fn parse_rels_typed(xml: &str) -> Vec<(String, String)> {
    use quick_xml::events::Event;
    use quick_xml::Reader;

    let mut reader = Reader::from_str(xml);
    let mut out = Vec::new();

    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) | Ok(Event::Empty(e)) => {
                if e.local_name().as_ref() == b"Relationship" {
                    let mut rel_type = String::new();
                    let mut target = String::new();
                    for attr in e.attributes().flatten() {
                        match attr.key.as_ref() {
                            b"Type" => {
                                rel_type = attr.unescape_value().unwrap_or_default().into_owned()
                            }
                            b"Target" => {
                                target = attr.unescape_value().unwrap_or_default().into_owned()
                            }
                            _ => {}
                        }
                    }
                    if !target.is_empty() {
                        out.push((rel_type, target));
                    }
                }
            }
            Ok(Event::Eof) => break,
            Err(_) => break,
            _ => {}
        }
    }

    out
}

/// legacy コメントパーツ（`xl/comments<N>.xml`）の
/// `<comment ref="B5"><text><r><t>..</t></r>...</text></comment>` を
/// `(addr, text)` の列として返す。`<text>` 直下の単純 `<t>` も、`<r><t>` の
/// リッチテキストランも連結する。`<rPh><t>フリガナ</t></rPh>`（日本語ふりがな注釈）は
/// 共有文字列と同様に実値でないため除外する。
fn parse_legacy_comments(xml: &str) -> Vec<(String, String)> {
    use quick_xml::events::Event;
    use quick_xml::Reader;

    let mut reader = Reader::from_str(xml);
    let mut result = Vec::new();
    let mut current = String::new();
    let mut current_addr = String::new();
    let mut in_t = false;
    let mut in_rph: u32 = 0;

    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) => {
                let local = e.local_name();
                if local.as_ref() == b"comment" {
                    current.clear();
                    current_addr.clear();
                    in_rph = 0;
                    for attr in e.attributes().flatten() {
                        if attr.key.as_ref() == b"ref" {
                            current_addr = attr.unescape_value().unwrap_or_default().into_owned();
                        }
                    }
                } else if local.as_ref() == b"rPh" {
                    in_rph += 1;
                } else if local.as_ref() == b"t" {
                    in_t = true;
                }
            }
            Ok(Event::Text(t)) => {
                if in_t && in_rph == 0 {
                    if let Ok(decoded) = t.decode() {
                        if let Ok(text) = quick_xml::escape::unescape(&decoded) {
                            current.push_str(&text);
                        }
                    }
                }
            }
            Ok(Event::GeneralRef(reference)) => {
                if in_t && in_rph == 0 {
                    if let Some(text) = decode_xml_general_ref(&reference) {
                        current.push_str(&text);
                    }
                }
            }
            Ok(Event::End(e)) => {
                let local = e.local_name();
                if local.as_ref() == b"t" {
                    in_t = false;
                } else if local.as_ref() == b"rPh" {
                    in_rph = in_rph.saturating_sub(1);
                } else if local.as_ref() == b"comment" {
                    if !current_addr.is_empty() && !current.is_empty() {
                        result.push((
                            std::mem::take(&mut current_addr),
                            std::mem::take(&mut current),
                        ));
                    }
                }
            }
            Ok(Event::Eof) => break,
            Err(_) => break,
            _ => {}
        }
    }

    result
}

/// threaded comment パーツ（`xl/threadedComments/threadedComment<N>.xml`）の
/// `<threadedComment ref="B5" ...><text>..</text></threadedComment>` を
/// `(addr, text)` の列として返す。`<text>` はリッチテキストランを持たない単純文字列。
/// 同一 ref に対する複数エントリ（スレッドの返信）は呼び出し側で連結する。
fn parse_threaded_comments(xml: &str) -> Vec<(String, String)> {
    use quick_xml::events::Event;
    use quick_xml::Reader;

    let mut reader = Reader::from_str(xml);
    let mut result = Vec::new();
    let mut current_addr = String::new();
    let mut current_text = String::new();
    let mut in_text = false;

    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) => {
                let local = e.local_name();
                if local.as_ref() == b"threadedComment" {
                    current_addr.clear();
                    for attr in e.attributes().flatten() {
                        if attr.key.as_ref() == b"ref" {
                            current_addr = attr.unescape_value().unwrap_or_default().into_owned();
                        }
                    }
                } else if local.as_ref() == b"text" {
                    in_text = true;
                    current_text.clear();
                }
            }
            Ok(Event::Text(t)) => {
                if in_text {
                    if let Ok(decoded) = t.decode() {
                        if let Ok(text) = quick_xml::escape::unescape(&decoded) {
                            current_text.push_str(&text);
                        }
                    }
                }
            }
            Ok(Event::GeneralRef(reference)) => {
                if in_text {
                    if let Some(text) = decode_xml_general_ref(&reference) {
                        current_text.push_str(&text);
                    }
                }
            }
            Ok(Event::End(e)) => {
                let local = e.local_name();
                if local.as_ref() == b"text" {
                    in_text = false;
                } else if local.as_ref() == b"threadedComment" {
                    if !current_addr.is_empty() && !current_text.is_empty() {
                        result.push((current_addr.clone(), std::mem::take(&mut current_text)));
                    }
                }
            }
            Ok(Event::Eof) => break,
            Err(_) => break,
            _ => {}
        }
    }

    result
}

/// 1 ワークシート（`worksheet_part`）の `_rels` を辿り、legacy コメント/threaded comment
/// の両方を読んで `addr -> コメント本文` のマップにまとめる。同一アドレスに両方あれば
/// threaded の内容を優先する（legacy 側は後方互換のプレースホルダのことが多いため）。
/// パーツ欠落・rels 無し・解析失敗はすべて空マップに落ちる（ベストエフォート）。
fn extract_sheet_comments<R: std::io::Read + std::io::Seek>(
    zip: &mut zip::ZipArchive<R>,
    worksheet_part: &str,
) -> std::collections::HashMap<String, String> {
    let (ws_dir, ws_file) = worksheet_part
        .rsplit_once('/')
        .unwrap_or(("", worksheet_part));
    let sheet_rels_path = format!("{ws_dir}/_rels/{ws_file}.rels");
    let sheet_rels_xml = match read_zip_text(zip, &sheet_rels_path) {
        Some(xml) => xml,
        None => return std::collections::HashMap::new(),
    };
    let rels = parse_rels_typed(&sheet_rels_xml);

    let mut out: std::collections::HashMap<String, String> = std::collections::HashMap::new();

    for (rel_type, target) in &rels {
        if !rel_type.ends_with("/comments") {
            continue;
        }
        let part = resolve_opc_target(ws_dir, target);
        if let Some(xml) = read_zip_text(zip, &part) {
            for (addr, text) in parse_legacy_comments(&xml) {
                out.insert(addr, text);
            }
        }
    }

    let mut threaded: std::collections::HashMap<String, String> = std::collections::HashMap::new();
    for (rel_type, target) in &rels {
        if !rel_type.contains("threadedComment") {
            continue;
        }
        let part = resolve_opc_target(ws_dir, target);
        if let Some(xml) = read_zip_text(zip, &part) {
            for (addr, text) in parse_threaded_comments(&xml) {
                threaded
                    .entry(addr)
                    .and_modify(|s: &mut String| {
                        s.push('\n');
                        s.push_str(&text);
                    })
                    .or_insert(text);
            }
        }
    }
    // threaded が取れたアドレスは legacy より優先して上書きする。
    for (addr, text) in threaded {
        out.insert(addr, text);
    }

    out
}

/// パース済みセル一覧に、シートから拾ったコメントを付与する。既存セルは `comment` を
/// 埋めるだけ、値も数式も無いがコメントだけ持つアドレスは新規セル（`CellKind::Empty`）
/// として追加する。疎モデルの「行→列の昇順」契約を保つため最後に再ソートする。
fn apply_comments(
    cells: &mut Vec<CellModel>,
    mut comments: std::collections::HashMap<String, String>,
) {
    for cell in cells.iter_mut() {
        if let Some(text) = comments.remove(&cell.addr) {
            cell.comment = Some(text);
        }
    }
    for (addr, text) in comments {
        let (row, col) = a1_to_rowcol(&addr);
        cells.push(CellModel {
            addr,
            row,
            col,
            value: String::new(),
            formula: None,
            kind: CellKind::Empty,
            comment: Some(text),
        });
    }
    cells.sort_by(|a, b| (a.row, a.col).cmp(&(b.row, b.col)));
}

#[cfg(test)]
mod spreadsheet_tests {
    use super::*;

    #[test]
    fn spreadsheet_parser_honors_pre_cancelled_job() {
        let cancel = AtomicBool::new(true);
        let result = parse_xlsx_reader_impl(std::io::Cursor::new(Vec::<u8>::new()), Some(&cancel));
        assert!(matches!(result, Err(GitError { kind: GitErrorKind::Canceled, .. })));
    }

    #[test]
    fn quick_xml_general_references_are_preserved_by_spreadsheet_parsers() {
        let shared = parse_shared_strings(
            r#"<sst><si><t>A&amp;&#x42;&lt;&apos;&quot;</t></si></sst>"#,
        );
        assert_eq!(shared, vec!["A&B<'\""]);

        let worksheet = r#"<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>A&amp;&#x42;</t></is></c></row></sheetData></worksheet>"#;
        let (_, _, cells) = parse_worksheet(worksheet, &[]);
        assert_eq!(cells[0].value, "A&B");

        let drawing = r#"<wsDr><oneCellAnchor><from><col>0</col><row>0</row></from><sp><txBody><p><r><t>A&amp;&#x42;</t></r></p></txBody></sp></oneCellAnchor></wsDr>"#;
        let anchors = parse_drawing_xml(drawing, &std::collections::HashMap::new(), "xl/drawings", 0);
        assert_eq!(anchors[0].text.as_deref(), Some("A&B"));

        let legacy = r#"<comments><comment ref="A1"><text><t>A&amp;&#x42;</t></text></comment></comments>"#;
        assert_eq!(parse_legacy_comments(legacy), vec![("A1".into(), "A&B".into())]);

        let threaded = r#"<ThreadedComments><threadedComment ref="A1"><text>A&amp;&#x42;</text></threadedComment></ThreadedComments>"#;
        assert_eq!(parse_threaded_comments(threaded), vec![("A1".into(), "A&B".into())]);
    }

    fn build_limit_test_zip(parts: &[(&str, &[u8])]) -> Vec<u8> {
        let cursor = std::io::Cursor::new(Vec::new());
        let mut writer = zip::ZipWriter::new(cursor);
        let options = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated);
        for (name, bytes) in parts {
            writer.start_file(*name, options).unwrap();
            writer.write_all(bytes).unwrap();
        }
        writer.finish().unwrap().into_inner()
    }

    #[test]
    fn spreadsheet_zip_limits_reject_entry_count_total_and_single_part() {
        let bytes = build_limit_test_zip(&[("a.xml", b"1234"), ("b.xml", b"56789")]);

        let mut zip = zip::ZipArchive::new(std::io::Cursor::new(&bytes)).unwrap();
        assert!(!zip_archive_within_limits(&mut zip, 1, 100, 100));

        let mut zip = zip::ZipArchive::new(std::io::Cursor::new(&bytes)).unwrap();
        assert!(!zip_archive_within_limits(&mut zip, 10, 8, 100));

        let mut zip = zip::ZipArchive::new(std::io::Cursor::new(&bytes)).unwrap();
        assert!(!zip_archive_within_limits(&mut zip, 10, 100, 4));

        let mut zip = zip::ZipArchive::new(std::io::Cursor::new(&bytes)).unwrap();
        assert!(zip_archive_within_limits(&mut zip, 2, 9, 5));
    }

    /// 行高・列幅（sheetFormatPr / cols / row@ht）を拾えること。
    /// 図形を Excel の生データからピクセル計算するための土台。
    #[test]
    fn parse_worksheet_extracts_row_heights_and_col_widths() {
        let xml = r#"<?xml version="1.0"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <dimension ref="A1:C3"/>
  <sheetFormatPr defaultRowHeight="18.5" defaultColWidth="10.25"/>
  <cols>
    <col min="1" max="2" width="20.5" customWidth="1"/>
    <col min="3" max="3" width="5" customWidth="1"/>
    <col min="9" max="4" width="99"/>
  </cols>
  <sheetData>
    <row r="1" ht="40.5" customHeight="1"><c r="A1"><v>1</v></c></row>
    <row r="2"><c r="A2"><v>2</v></c></row>
    <row r="3" ht="12"><c r="A3"><v>3</v></c></row>
  </sheetData>
</worksheet>"#;
        let (dimension, geom, cells) = parse_worksheet(xml, &[]);

        assert_eq!(dimension.as_deref(), Some("A1:C3"));
        assert_eq!(cells.len(), 3);
        assert_eq!(geom.default_row_height, Some(18.5));
        assert_eq!(geom.default_col_width, Some(10.25));

        // min>max の壊れた col 指定は捨てる。
        let spans: Vec<(u32, u32, f64)> = geom
            .col_widths
            .iter()
            .map(|c| (c.min, c.max, c.width))
            .collect();
        assert_eq!(spans, vec![(1, 2, 20.5), (3, 3, 5.0)]);

        // ht を持つ行だけが入る（r=2 は既定値なので入らない）。
        let heights: Vec<(u32, f64)> = geom.row_heights.iter().map(|r| (r.row, r.height)).collect();
        assert_eq!(heights, vec![(1, 40.5), (3, 12.0)]);
    }

    /// 図形アンカーのセル内オフセット（EMU）と oneCellAnchor の実寸を拾えること。
    /// これが無いとセルの途中に置かれた図形の位置・大きさが再現できない。
    #[test]
    fn parse_drawing_extracts_offsets_and_extent() {
        let rid_to_media = std::collections::HashMap::from([(
            "rId1".to_string(),
            "../media/image1.png".to_string(),
        )]);
        let xml = r#"<?xml version="1.0"?>
<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing"
          xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
          xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <xdr:twoCellAnchor>
    <xdr:from><xdr:col>1</xdr:col><xdr:colOff>9525</xdr:colOff><xdr:row>2</xdr:row><xdr:rowOff>19050</xdr:rowOff></xdr:from>
    <xdr:to><xdr:col>4</xdr:col><xdr:colOff>28575</xdr:colOff><xdr:row>6</xdr:row><xdr:rowOff>38100</xdr:rowOff></xdr:to>
    <xdr:pic><xdr:blipFill><a:blip r:embed="rId1"/></xdr:blipFill></xdr:pic>
  </xdr:twoCellAnchor>
  <xdr:oneCellAnchor>
    <xdr:from><xdr:col>0</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>0</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from>
    <xdr:ext cx="952500" cy="476250"/>
    <xdr:sp><xdr:txBody><a:p><a:r><a:t>メモ</a:t></a:r></a:p></xdr:txBody></xdr:sp>
  </xdr:oneCellAnchor>
</xdr:wsDr>"#;
        let anchors = parse_drawing_xml(xml, &rid_to_media, "xl/drawings", 0);

        assert_eq!(anchors.len(), 2, "画像と図形の2件: {anchors:?}");

        let img = &anchors[0];
        assert!(matches!(img.kind, DrawingKind::Image));
        assert_eq!(img.media_name.as_deref(), Some("xl/media/image1.png"));
        assert_eq!((img.from_col, img.from_row), (1, 2));
        assert_eq!((img.to_col, img.to_row), (Some(4), Some(6)));
        assert_eq!(img.from_col_off, Some(9525), "1px 相当の EMU");
        assert_eq!(img.from_row_off, Some(19050));
        assert_eq!(img.to_col_off, Some(28575));
        assert_eq!(img.to_row_off, Some(38100));

        let shape = &anchors[1];
        assert!(matches!(shape.kind, DrawingKind::Shape));
        assert_eq!(shape.text.as_deref(), Some("メモ"));
        // oneCellAnchor は to セルを持たず、実寸は ext から取る。
        assert_eq!(shape.to_col, None);
        assert_eq!(shape.ext_cx, Some(952500), "100px 相当");
        assert_eq!(shape.ext_cy, Some(476250), "50px 相当");
    }

    /// 最小構成の .xlsx をメモリ上に組み立てる：
    /// - A1: 共有文字列 "Hello"
    /// - B1: 数値 42
    /// - C1: 数式 "B1*2"（キャッシュ値 84）
    fn build_test_xlsx() -> Vec<u8> {
        let cursor = std::io::Cursor::new(Vec::new());
        let mut writer = zip::ZipWriter::new(cursor);
        let options = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Stored);

        let content_types = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>
</Types>"#;

        let root_rels = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>"#;

        let workbook_xml = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets>
<sheet name="Sheet1" sheetId="1" r:id="rId1"/>
</sheets>
</workbook>"#;

        let workbook_rels = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>
</Relationships>"#;

        let shared_strings = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="1" uniqueCount="1">
<si><t>Hello</t></si>
</sst>"#;

        let sheet1 = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<dimension ref="A1:C1"/>
<sheetData>
<row r="1">
<c r="A1" t="s"><v>0</v></c>
<c r="B1"><v>42</v></c>
<c r="C1"><f>B1*2</f><v>84</v></c>
</row>
</sheetData>
</worksheet>"#;

        writer.start_file("[Content_Types].xml", options).unwrap();
        writer.write_all(content_types.as_bytes()).unwrap();
        writer.start_file("_rels/.rels", options).unwrap();
        writer.write_all(root_rels.as_bytes()).unwrap();
        writer.start_file("xl/workbook.xml", options).unwrap();
        writer.write_all(workbook_xml.as_bytes()).unwrap();
        writer
            .start_file("xl/_rels/workbook.xml.rels", options)
            .unwrap();
        writer.write_all(workbook_rels.as_bytes()).unwrap();
        writer.start_file("xl/sharedStrings.xml", options).unwrap();
        writer.write_all(shared_strings.as_bytes()).unwrap();
        writer
            .start_file("xl/worksheets/sheet1.xml", options)
            .unwrap();
        writer.write_all(sheet1.as_bytes()).unwrap();

        writer.finish().unwrap().into_inner()
    }

    #[test]
    fn parse_xlsx_minimal_workbook() {
        let bytes = build_test_xlsx();
        let model = parse_xlsx(&bytes);

        assert!(!model.unsupported);
        assert_eq!(model.sheets.len(), 1);
        let sheet = &model.sheets[0];
        assert_eq!(sheet.name, "Sheet1");
        assert_eq!(sheet.index, 0);
        assert_eq!(sheet.dimension.as_deref(), Some("A1:C1"));
        assert_eq!(sheet.cells.len(), 3);

        let a1 = sheet
            .cells
            .iter()
            .find(|c| c.addr == "A1")
            .expect("A1 present");
        assert_eq!(a1.value, "Hello");
        assert_eq!(a1.row, 1);
        assert_eq!(a1.col, 1);
        assert!(a1.formula.is_none());
        assert!(matches!(a1.kind, CellKind::String));

        let b1 = sheet
            .cells
            .iter()
            .find(|c| c.addr == "B1")
            .expect("B1 present");
        assert_eq!(b1.value, "42");
        assert_eq!(b1.row, 1);
        assert_eq!(b1.col, 2);
        assert!(b1.formula.is_none());
        assert!(matches!(b1.kind, CellKind::Number));

        let c1 = sheet
            .cells
            .iter()
            .find(|c| c.addr == "C1")
            .expect("C1 present");
        assert_eq!(c1.value, "84");
        assert_eq!(c1.row, 1);
        assert_eq!(c1.col, 3);
        assert_eq!(c1.formula.as_deref(), Some("B1*2"));
        assert!(matches!(c1.kind, CellKind::Number));
    }

    /// `<rPh>`（日本語ふりがな注釈）を含む xlsx をメモリ上に組み立てる：
    /// - A1: 共有文字列（単純 `<t>`）"漢字" + rPh "カンジ"
    /// - A2: 共有文字列（リッチテキストラン `<r><t>`）"A"+"B" + rPh "エー"
    /// - A3: インライン文字列 `<is>` "本文" + rPh "ホンブン"
    /// いずれも `<rPh>` 内の `<t>` はふりがなであり実値ではないため、パース結果に混入してはならない。
    fn build_ruby_test_xlsx() -> Vec<u8> {
        let cursor = std::io::Cursor::new(Vec::new());
        let mut writer = zip::ZipWriter::new(cursor);
        let options = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Stored);

        let content_types = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>
</Types>"#;

        let root_rels = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>"#;

        let workbook_xml = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets>
<sheet name="Sheet1" sheetId="1" r:id="rId1"/>
</sheets>
</workbook>"#;

        let workbook_rels = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>
</Relationships>"#;

        // si[0]: 単純 <t> + rPh。si[1]: リッチテキストラン <r><t> 2 本 + rPh。
        let shared_strings = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="2" uniqueCount="2">
<si><t>漢字</t><rPh sb="0" eb="2"><t>カンジ</t></rPh><phoneticPr fontId="1"/></si>
<si><r><t>A</t></r><r><t>B</t></r><rPh sb="0" eb="1"><t>エー</t></rPh><phoneticPr fontId="1"/></si>
</sst>"#;

        let sheet1 = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<dimension ref="A1:A3"/>
<sheetData>
<row r="1">
<c r="A1" t="s"><v>0</v></c>
</row>
<row r="2">
<c r="A2" t="s"><v>1</v></c>
</row>
<row r="3">
<c r="A3" t="inlineStr"><is><t>本文</t><rPh sb="0" eb="2"><t>ホンブン</t></rPh><phoneticPr fontId="1"/></is></c>
</row>
</sheetData>
</worksheet>"#;

        writer.start_file("[Content_Types].xml", options).unwrap();
        writer.write_all(content_types.as_bytes()).unwrap();
        writer.start_file("_rels/.rels", options).unwrap();
        writer.write_all(root_rels.as_bytes()).unwrap();
        writer.start_file("xl/workbook.xml", options).unwrap();
        writer.write_all(workbook_xml.as_bytes()).unwrap();
        writer
            .start_file("xl/_rels/workbook.xml.rels", options)
            .unwrap();
        writer.write_all(workbook_rels.as_bytes()).unwrap();
        writer.start_file("xl/sharedStrings.xml", options).unwrap();
        writer.write_all(shared_strings.as_bytes()).unwrap();
        writer
            .start_file("xl/worksheets/sheet1.xml", options)
            .unwrap();
        writer.write_all(sheet1.as_bytes()).unwrap();

        writer.finish().unwrap().into_inner()
    }

    #[test]
    fn parse_xlsx_excludes_ruby_phonetic_text() {
        let bytes = build_ruby_test_xlsx();
        let model = parse_xlsx(&bytes);

        assert!(!model.unsupported);
        assert_eq!(model.sheets.len(), 1);
        let sheet = &model.sheets[0];
        assert_eq!(sheet.cells.len(), 3);

        // 共有文字列・単純 <t>："漢字" のみ。<rPh><t>カンジ</t></rPh> は混入しない。
        let a1 = sheet
            .cells
            .iter()
            .find(|c| c.addr == "A1")
            .expect("A1 present");
        assert_eq!(a1.value, "漢字");

        // 共有文字列・リッチテキストラン：<r><t>A</t></r><r><t>B</t></r> は連結して "AB"。
        // rPh のふりがな "エー" は落ちる。
        let a2 = sheet
            .cells
            .iter()
            .find(|c| c.addr == "A2")
            .expect("A2 present");
        assert_eq!(a2.value, "AB");

        // インライン文字列（t="inlineStr" の <is>）でも同様に rPh を除外する。
        let a3 = sheet
            .cells
            .iter()
            .find(|c| c.addr == "A3")
            .expect("A3 present");
        assert_eq!(a3.value, "本文");
    }

    /// 3本の `<r><t>` ランを持つ共有文字列・インライン文字列の xlsx を組み立てる：
    /// - A1: 共有文字列 `<si><r><t>part1</t></r><r><t>part2</t></r><r><t>part3</t></r></si>`
    /// - A2: インライン文字列 `<is>` に同じ3ラン構成
    /// 先頭ランだけで打ち切らず、全ランを連結した "part1part2part3" になるべき。
    fn build_multirun_rich_text_xlsx() -> Vec<u8> {
        let cursor = std::io::Cursor::new(Vec::new());
        let mut writer = zip::ZipWriter::new(cursor);
        let options = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Stored);

        let content_types = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>
</Types>"#;

        let root_rels = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>"#;

        let workbook_xml = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets>
<sheet name="Sheet1" sheetId="1" r:id="rId1"/>
</sheets>
</workbook>"#;

        let workbook_rels = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>
</Relationships>"#;

        let shared_strings = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="1" uniqueCount="1">
<si><r><t>part1</t></r><r><t>part2</t></r><r><t>part3</t></r></si>
</sst>"#;

        let sheet1 = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<dimension ref="A1:A2"/>
<sheetData>
<row r="1">
<c r="A1" t="s"><v>0</v></c>
</row>
<row r="2">
<c r="A2" t="inlineStr"><is><r><t>part1</t></r><r><t>part2</t></r><r><t>part3</t></r></is></c>
</row>
</sheetData>
</worksheet>"#;

        writer.start_file("[Content_Types].xml", options).unwrap();
        writer.write_all(content_types.as_bytes()).unwrap();
        writer.start_file("_rels/.rels", options).unwrap();
        writer.write_all(root_rels.as_bytes()).unwrap();
        writer.start_file("xl/workbook.xml", options).unwrap();
        writer.write_all(workbook_xml.as_bytes()).unwrap();
        writer
            .start_file("xl/_rels/workbook.xml.rels", options)
            .unwrap();
        writer.write_all(workbook_rels.as_bytes()).unwrap();
        writer.start_file("xl/sharedStrings.xml", options).unwrap();
        writer.write_all(shared_strings.as_bytes()).unwrap();
        writer
            .start_file("xl/worksheets/sheet1.xml", options)
            .unwrap();
        writer.write_all(sheet1.as_bytes()).unwrap();

        writer.finish().unwrap().into_inner()
    }

    #[test]
    fn parse_xlsx_concatenates_all_rich_text_runs() {
        let bytes = build_multirun_rich_text_xlsx();
        let model = parse_xlsx(&bytes);

        assert!(!model.unsupported);
        assert_eq!(model.sheets.len(), 1);
        let sheet = &model.sheets[0];

        // 共有文字列：3本の <r><t> ランを全部連結する（先頭ランだけで打ち切らない）。
        let a1 = sheet
            .cells
            .iter()
            .find(|c| c.addr == "A1")
            .expect("A1 present");
        assert_eq!(a1.value, "part1part2part3");

        // インライン文字列（<is>）でも同様に3本の <r><t> ランを全部連結する。
        let a2 = sheet
            .cells
            .iter()
            .find(|c| c.addr == "A2")
            .expect("A2 present");
        assert_eq!(a2.value, "part1part2part3");
    }

    #[test]
    fn parse_xlsx_unsupported_for_non_zip_or_empty() {
        let model = parse_xlsx(b"not a zip");
        assert!(model.unsupported);
        assert!(model.sheets.is_empty());
        assert!(model.media.is_empty());
        assert!(model.macros.is_empty());

        let empty_model = parse_xlsx(b"");
        assert!(empty_model.unsupported);
    }

    /// legacy コメント + threaded comment を含む xlsx をメモリ上に組み立てる：
    /// - A1: 値 42（既存セル）に legacy コメント "メモ"（+ rPh "フリガナ" を含めて除外を検証）
    /// - B2: sheetData に無い（値も数式も無い）が、legacy 側にプレースホルダ "legacy placeholder"、
    ///   threaded 側に "Real threaded text" を持つ → コメントのみのセルとして新規に現れ、
    ///   同一アドレスは threaded の内容が優先されるはず。
    fn build_comment_test_xlsx() -> Vec<u8> {
        let cursor = std::io::Cursor::new(Vec::new());
        let mut writer = zip::ZipWriter::new(cursor);
        let options = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Stored);

        let content_types = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
</Types>"#;

        let root_rels = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>"#;

        let workbook_xml = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets>
<sheet name="Sheet1" sheetId="1" r:id="rId1"/>
</sheets>
</workbook>"#;

        let workbook_rels = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
</Relationships>"#;

        let sheet1 = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<dimension ref="A1:B2"/>
<sheetData>
<row r="1">
<c r="A1"><v>42</v></c>
</row>
</sheetData>
</worksheet>"#;

        let sheet1_rels = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="../comments1.xml"/>
<Relationship Id="rId2" Type="http://schemas.microsoft.com/office/2017/10/relationships/threadedComment" Target="../threadedComments/threadedComment1.xml"/>
</Relationships>"#;

        // A1: 単純 <t> "メモ" + rPh "フリガナ"（除外対象）。B2: プレースホルダ（threaded に上書きされる想定）。
        let comments1 = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<comments xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<authors><author>Author</author></authors>
<commentList>
<comment ref="A1" authorId="0"><text><t>メモ</t><rPh sb="0" eb="1"><t>フリガナ</t></rPh></text></comment>
<comment ref="B2" authorId="0"><text><t>legacy placeholder</t></text></comment>
</commentList>
</comments>"#;

        let threaded_comment1 = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<ThreadedComments xmlns="http://schemas.microsoft.com/office/spreadsheetml/2018/threadedcomments">
<threadedComment ref="B2" dT="2024-01-01T00:00:00.00Z" personId="{00000000-0000-0000-0000-000000000000}" id="{00000000-0000-0000-0000-000000000001}"><text>Real threaded text</text></threadedComment>
</ThreadedComments>"#;

        writer.start_file("[Content_Types].xml", options).unwrap();
        writer.write_all(content_types.as_bytes()).unwrap();
        writer.start_file("_rels/.rels", options).unwrap();
        writer.write_all(root_rels.as_bytes()).unwrap();
        writer.start_file("xl/workbook.xml", options).unwrap();
        writer.write_all(workbook_xml.as_bytes()).unwrap();
        writer
            .start_file("xl/_rels/workbook.xml.rels", options)
            .unwrap();
        writer.write_all(workbook_rels.as_bytes()).unwrap();
        writer
            .start_file("xl/worksheets/sheet1.xml", options)
            .unwrap();
        writer.write_all(sheet1.as_bytes()).unwrap();
        writer
            .start_file("xl/worksheets/_rels/sheet1.xml.rels", options)
            .unwrap();
        writer.write_all(sheet1_rels.as_bytes()).unwrap();
        writer.start_file("xl/comments1.xml", options).unwrap();
        writer.write_all(comments1.as_bytes()).unwrap();
        writer
            .start_file("xl/threadedComments/threadedComment1.xml", options)
            .unwrap();
        writer.write_all(threaded_comment1.as_bytes()).unwrap();

        writer.finish().unwrap().into_inner()
    }

    #[test]
    fn parse_xlsx_attaches_cell_comments() {
        let bytes = build_comment_test_xlsx();
        let model = parse_xlsx(&bytes);

        assert!(!model.unsupported);
        assert_eq!(model.sheets.len(), 1);
        let sheet = &model.sheets[0];
        // A1（値あり）+ B2（コメントのみ、値/数式無し）の 2 セル。
        assert_eq!(sheet.cells.len(), 2);
        // 疎モデルの「行→列の昇順」契約を保っているか。
        assert_eq!(sheet.cells[0].addr, "A1");
        assert_eq!(sheet.cells[1].addr, "B2");

        let a1 = sheet
            .cells
            .iter()
            .find(|c| c.addr == "A1")
            .expect("A1 present");
        assert_eq!(a1.value, "42");
        // legacy コメント本文のみ（rPh のふりがな "フリガナ" は混入しない）。
        assert_eq!(a1.comment.as_deref(), Some("メモ"));

        let b2 = sheet
            .cells
            .iter()
            .find(|c| c.addr == "B2")
            .expect("B2 present (comment-only cell)");
        assert_eq!(b2.value, "");
        assert!(b2.formula.is_none());
        assert!(matches!(b2.kind, CellKind::Empty));
        assert_eq!(b2.row, 2);
        assert_eq!(b2.col, 2);
        // 同一アドレスに legacy と threaded の両方があるときは threaded を優先する。
        assert_eq!(b2.comment.as_deref(), Some("Real threaded text"));
    }
}

#[cfg(all(test, windows))]
mod reserved_path_tests {
    use super::*;

    #[test]
    fn extended_length_path_adds_prefix() {
        let p = to_extended_length_path(Path::new(r"C:\repo\nul"));
        assert_eq!(p, PathBuf::from(r"\\?\C:\repo\nul"));
    }

    #[test]
    fn extended_length_path_normalizes_forward_slashes() {
        let p = to_extended_length_path(Path::new("C:/repo/sub/nul"));
        assert_eq!(p, PathBuf::from(r"\\?\C:\repo\sub\nul"));
    }

    #[test]
    fn extended_length_path_is_idempotent() {
        let p = to_extended_length_path(Path::new(r"\\?\C:\repo\nul"));
        assert_eq!(p, PathBuf::from(r"\\?\C:\repo\nul"));
    }
}

#[cfg(test)]
mod broken_diff_driver_tests {
    use super::*;

    #[test]
    fn absolute_nonexistent_path_is_missing() {
        assert!(program_is_missing(
            r"C:\definitely\not\a\real\path\git-xl-diff.exe"
        ));
    }

    #[test]
    fn absolute_existing_path_is_not_missing() {
        // 自分自身のテストバイナリの絶対パスは実在するファイルのはず。
        let exe = std::env::current_exe().expect("current_exe");
        let exe_str = exe.to_string_lossy().into_owned();
        assert!(!program_is_missing(&exe_str));
    }

    #[test]
    fn empty_program_is_missing() {
        assert!(program_is_missing(""));
    }

    #[test]
    fn parse_config_regexp_line_splits_key_and_value() {
        let (key, value) =
            parse_config_regexp_line("diff.xl.command git-xl-diff.exe -- %f").unwrap();
        assert_eq!(key, "diff.xl.command");
        assert_eq!(value, "git-xl-diff.exe -- %f");
    }

    #[test]
    fn parse_config_regexp_line_ignores_blank() {
        assert!(parse_config_regexp_line("").is_none());
        assert!(parse_config_regexp_line("   ").is_none());
    }

    #[test]
    fn parse_program_from_value_takes_first_token() {
        assert_eq!(
            parse_program_from_value("git-xl-diff.exe -- %f"),
            "git-xl-diff.exe"
        );
    }

    #[test]
    fn parse_program_from_value_handles_quoted_path_with_spaces() {
        assert_eq!(
            parse_program_from_value(r#""C:\Program Files\Git-XL\git-xl-diff.exe" -- %f"#),
            r"C:\Program Files\Git-XL\git-xl-diff.exe"
        );
    }
}

/// A/B の堅牢性修正のテスト。
/// - A: 初回コミット前の空リポジトリで `log`/`commit_count` がエラーにならず緩く既定値を返すこと。
/// - B: 埋め込みリポジトリ（ディレクトリ）を選択しても `file_content` がエラーにならないこと。
/// 実際の `git` バイナリを一時ディレクトリで動かして検証する（他のテストと違い純関数ではなく
/// 統合テストだが、このプロジェクトは `git` サブプロセス前提のため CI/開発機に必ず存在する）。
#[cfg(test)]
mod robustness_tests {
    use super::*;

    #[test]
    fn is_no_commits_yet_error_matches_known_patterns_only() {
        assert!(is_no_commits_yet_error(
            "fatal: your current branch 'master' does not have any commits yet"
        ));
        assert!(is_no_commits_yet_error("fatal: bad revision 'HEAD'"));
        assert!(is_no_commits_yet_error(
            "fatal: ambiguous argument 'HEAD': unknown revision or path not in the working tree."
        ));
        // 無関係なエラーまで緩く握り潰さないこと（HEAD 言及の無い unknown revision 等）。
        assert!(!is_no_commits_yet_error(
            "fatal: ambiguous argument 'no-such-branch': unknown revision or path not in the working tree."
        ));
        assert!(!is_no_commits_yet_error("fatal: not a git repository"));
    }

    /// 一意な一時ディレクトリパスを用意する（テスト間の衝突を避ける）。呼び出し側が
    /// 使い終わったら `remove_dir_all` で片付ける。
    fn unique_temp_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        std::env::temp_dir().join(format!(
            "astrolabe-test-{label}-{}-{}",
            std::process::id(),
            nanos
        ))
    }

    #[test]
    fn log_and_commit_count_degrade_gracefully_before_first_commit() {
        let repo_path = unique_temp_dir("empty-repo");
        let path_str = repo_path.to_string_lossy().into_owned();
        let cli = GitCli::new(repo_path.clone());
        cli.init(&path_str)
            .expect("git init should succeed on a fresh temp dir");

        let opts = LogOptions {
            skip: 0,
            limit: 0,
            refs: None,
            grep: None,
            author: None,
            path: None,
            since: None,
            until: None,
            pickaxe: None,
            pickaxe_mode: None,
            follow: None,
            regex: None,
        };
        let commits = cli
            .log(&opts)
            .expect("log() must not error before the first commit");
        assert!(commits.is_empty());

        let count = cli
            .commit_count(None)
            .expect("commit_count() must not error before the first commit");
        assert_eq!(count, 0);

        let _ = std::fs::remove_dir_all(&repo_path);
    }

    #[test]
    fn file_content_on_embedded_repo_directory_does_not_error() {
        let repo_path = unique_temp_dir("nested-repo-parent");
        let path_str = repo_path.to_string_lossy().into_owned();
        let cli = GitCli::new(repo_path.clone());
        cli.init(&path_str)
            .expect("git init should succeed on a fresh temp dir");

        // 親リポジトリに何もない状態で、直下に別の git リポジトリ（埋め込み/ネストされた clone）
        // を作る。§B のバグ再現条件：`git status` はこれを展開せず `nested/` 1行のまま返す。
        let nested_dir = repo_path.join("nested");
        let nested_str = nested_dir.to_string_lossy().into_owned();
        GitCli::new(nested_dir.clone())
            .init(&nested_str)
            .expect("nested git init should succeed");

        // status がディレクトリのまま（展開されず）untracked として返すことを確認する
        // （バグ再現条件そのものの検証）。
        let status = cli.status().expect("status should succeed");
        let all_unstaged: Vec<&str> = status.unstaged.iter().map(|f| f.path.as_str()).collect();
        assert!(
            all_unstaged
                .iter()
                .any(|p| p.trim_end_matches('/') == "nested"),
            "expected an un-expanded 'nested/' entry, got: {all_unstaged:?}"
        );

        // これが本題：このディレクトリパスを Workdir 参照で読んでもエラーにならない
        // （修正前は fs::read がディレクトリで失敗し「差分の取得に失敗しました」になっていた）。
        let content = cli
            .file_content("nested", &ContentRef::Workdir)
            .expect("file_content on a directory must not error, it should degrade gracefully");
        assert!(!content.is_binary);
        assert!(content.text.is_empty());

        let _ = std::fs::remove_dir_all(&repo_path);
    }

    /// #2 設定編集: local スコープは常に `<git-dir>/config` に解決され、読み書きの
    /// 往復（read → write → read）が一致すること。writable も true になること
    /// （テスト用一時ディレクトリなので通常は書き込み可能）。
    #[test]
    fn read_write_config_file_local_scope_round_trips() {
        let repo_path = unique_temp_dir("config-local-repo");
        let path_str = repo_path.to_string_lossy().into_owned();
        let cli = GitCli::new(repo_path.clone());
        cli.init(&path_str)
            .expect("git init should succeed on a fresh temp dir");

        let before = cli
            .read_config_file("local")
            .expect("read_config_file(local) should succeed");
        assert_eq!(before.scope, "local");
        assert!(
            before.writable,
            "freshly init'd repo's local config should be writable"
        );
        assert!(
            before.path.replace('\\', "/").ends_with(".git/config"),
            "local config path should resolve to <git-dir>/config, got: {}",
            before.path
        );
        // git init 直後でも [core] セクション等は書かれているはずで空にはならない。
        assert!(!before.content.is_empty());

        let marker = "\n[user]\n\tname = astrolabe-test\n";
        let next_content = format!("{}{}", before.content, marker);
        cli.write_config_file("local", &next_content)
            .expect("write_config_file(local) should succeed");

        let after = cli
            .read_config_file("local")
            .expect("read_config_file(local) after write should succeed");
        assert_eq!(after.content, next_content);

        let _ = std::fs::remove_dir_all(&repo_path);
    }

    /// #2 有効値ビュー: -z 出力のパースと、system/global/local の重複解決（勝ち判定）。
    #[test]
    fn parse_config_scope_z_splits_triples_and_first_newline() {
        // scope \0 origin \0 key\nvalue \0 の繰り返し（末尾に空トークンが付く形も再現）。
        let raw = "system\u{0}file:/etc/gitconfig\u{0}core.autocrlf\ninput\u{0}\
                   local\u{0}file:.git/config\u{0}user.name\nLocal Person\u{0}\
                   local\u{0}file:.git/config\u{0}bool.key\u{0}";
        let triples = parse_config_scope_z(raw.as_bytes());
        assert_eq!(
            triples,
            vec![
                (
                    "system".to_string(),
                    "core.autocrlf".to_string(),
                    "input".to_string()
                ),
                (
                    "local".to_string(),
                    "user.name".to_string(),
                    "Local Person".to_string()
                ),
                // 値の無いブール系キーは改行が無く value=""。
                ("local".to_string(), "bool.key".to_string(), "".to_string()),
            ]
        );
    }

    #[test]
    fn aggregate_config_entries_prefers_local_over_global_over_system() {
        let triples = vec![
            (
                "system".to_string(),
                "core.autocrlf".to_string(),
                "true".to_string(),
            ),
            (
                "global".to_string(),
                "core.autocrlf".to_string(),
                "input".to_string(),
            ),
            (
                "local".to_string(),
                "core.autocrlf".to_string(),
                "false".to_string(),
            ),
        ];
        let entries = aggregate_config_entries(&triples);
        assert_eq!(entries.len(), 1);
        let e = &entries[0];
        assert_eq!(e.key, "core.autocrlf");
        assert_eq!(e.system.as_deref(), Some("true"));
        assert_eq!(e.global.as_deref(), Some("input"));
        assert_eq!(e.local.as_deref(), Some("false"));
        assert_eq!(e.effective_value, "false");
        assert_eq!(e.effective_scope, "local");
    }

    #[test]
    fn aggregate_config_entries_system_wins_when_only_system_set() {
        // system だけに設定されているキー（例: core.longpaths が system 由来で効いている）。
        let triples = vec![(
            "system".to_string(),
            "core.longpaths".to_string(),
            "true".to_string(),
        )];
        let entries = aggregate_config_entries(&triples);
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].effective_scope, "system");
        assert_eq!(entries[0].effective_value, "true");
        assert!(entries[0].local.is_none());
        assert!(entries[0].global.is_none());
    }

    #[test]
    fn aggregate_config_entries_same_scope_last_value_wins_and_worktree_folds_into_local() {
        let triples = vec![
            // 同一 scope 内の多値は最後勝ち（git の実効と一致）。
            (
                "local".to_string(),
                "multi.val".to_string(),
                "one".to_string(),
            ),
            (
                "local".to_string(),
                "multi.val".to_string(),
                "two".to_string(),
            ),
            // worktree は local に寄せる。
            (
                "worktree".to_string(),
                "wt.only".to_string(),
                "wtval".to_string(),
            ),
            // command scope は表から除外される。
            (
                "command".to_string(),
                "cmd.only".to_string(),
                "x".to_string(),
            ),
        ];
        let entries = aggregate_config_entries(&triples);
        // multi.val, wt.only の 2 件のみ（cmd.only は除外）。BTreeMap で key 昇順。
        let keys: Vec<&str> = entries.iter().map(|e| e.key.as_str()).collect();
        assert_eq!(keys, vec!["multi.val", "wt.only"]);
        let multi = entries.iter().find(|e| e.key == "multi.val").unwrap();
        assert_eq!(multi.local.as_deref(), Some("two"));
        assert_eq!(multi.effective_value, "two");
        let wt = entries.iter().find(|e| e.key == "wt.only").unwrap();
        assert_eq!(wt.local.as_deref(), Some("wtval"));
        assert_eq!(wt.effective_scope, "local");
    }

    #[test]
    fn aggregate_config_entries_empty_input_is_empty() {
        assert!(aggregate_config_entries(&[]).is_empty());
        assert!(parse_config_scope_z(b"").is_empty());
    }

    /// #2 設定編集: まだファイルが存在しない global スコープでも（このプロセスでは
    /// 実際の `~/.gitconfig` を差し替えられないため）パス解決自体が壊れずに
    /// 何らかの絶対パスを返すこと（空文字にならないこと）を確認する軽い健全性チェック。
    #[test]
    fn resolve_config_path_global_never_panics_and_yields_nonempty_path_when_home_known() {
        let repo_path = unique_temp_dir("config-global-repo");
        let path_str = repo_path.to_string_lossy().into_owned();
        let cli = GitCli::new(repo_path.clone());
        cli.init(&path_str)
            .expect("git init should succeed on a fresh temp dir");

        // 実行環境に USERPROFILE/HOME のどちらかは通っている前提（CI/開発機とも）。
        let result = cli
            .read_config_file("global")
            .expect("read_config_file(global) should not error");
        assert_eq!(result.scope, "global");
        assert!(
            !result.path.is_empty(),
            "global config path should resolve to a real path in this environment"
        );

        let _ = std::fs::remove_dir_all(&repo_path);
    }

    /// ファイル内容検索（Ctrl+Shift+F）。追跡＋未追跡を対象にし、0 件はエラーにしない。
    #[test]
    fn grep_finds_matches_in_tracked_and_untracked_files() {
        let repo_path = unique_temp_dir("grep-repo");
        let path_str = repo_path.to_string_lossy().into_owned();
        let cli = GitCli::new(repo_path.clone());
        cli.init(&path_str).expect("git init");
        cli.run(&["config", "user.email", "astrolabe-test@example.com"])
            .expect("email");
        cli.run(&["config", "user.name", "astrolabe-test"])
            .expect("name");

        std::fs::create_dir_all(repo_path.join("src")).expect("mkdir");
        std::fs::write(
            repo_path.join("src/a.rs"),
            "fn alpha() {}\nlet needle = 1;\n",
        )
        .expect("a");
        std::fs::write(repo_path.join(".gitignore"), "ignored.txt\n").expect("gitignore");
        cli.run(&["add", "."]).expect("add");
        cli.run(&["commit", "-m", "init"]).expect("commit");

        // 未追跡（新規）ファイルと、無視されるファイル。両方に needle を入れる。
        std::fs::write(repo_path.join("src/b.rs"), "// needle here\n").expect("b");
        std::fs::write(repo_path.join("ignored.txt"), "needle\n").expect("ignored");

        let q = GrepQuery {
            pattern: "needle".into(),
            regex: false,
            case_sensitive: false,
            include_untracked: true,
            path_filter: None,
            path_exclude: None,
        };
        let res = cli.grep(&q).expect("grep should succeed");
        let paths: Vec<&str> = res.matches.iter().map(|m| m.path.as_str()).collect();

        assert!(
            paths.contains(&"src/a.rs"),
            "追跡ファイルがヒットする: {paths:?}"
        );
        assert!(
            paths.contains(&"src/b.rs"),
            "未追跡ファイルもヒットする: {paths:?}"
        );
        assert!(
            !paths.contains(&"ignored.txt"),
            ".gitignore 対象は出さない: {paths:?}"
        );
        assert!(!res.truncated);

        // 行番号と本文が取れている。
        let a = res
            .matches
            .iter()
            .find(|m| m.path == "src/a.rs")
            .expect("a.rs hit");
        assert_eq!(a.line, 2, "1 始まりの行番号");
        assert!(a.text.contains("needle"));

        // ヒット 0 件は Err ではなく空結果（git grep は exit 1 を返す）。
        let none = cli
            .grep(&GrepQuery {
                pattern: "definitely-not-present-xyzzy".into(),
                ..q.clone()
            })
            .expect("0 件でもエラーにしない");
        assert!(none.matches.is_empty());
        assert!(!none.truncated);

        // 大文字小文字の区別。
        let upper = GrepQuery {
            pattern: "NEEDLE".into(),
            case_sensitive: true,
            ..q.clone()
        };
        assert!(
            cli.grep(&upper).expect("grep").matches.is_empty(),
            "区別ありでは一致しない"
        );
        let upper_ci = GrepQuery {
            pattern: "NEEDLE".into(),
            case_sensitive: false,
            ..q.clone()
        };
        assert!(
            !cli.grep(&upper_ci).expect("grep").matches.is_empty(),
            "区別なしなら一致する"
        );

        // 固定文字列モードでは正規表現メタ文字がそのまま扱われる（エラーにならない）。
        let literal = GrepQuery {
            pattern: "alpha(".into(),
            regex: false,
            ..q.clone()
        };
        assert!(!cli
            .grep(&literal)
            .expect("固定文字列は括弧でも壊れない")
            .matches
            .is_empty());

        // pathspec 絞り込み。
        let filtered = GrepQuery {
            path_filter: Some("src/a.rs".into()),
            ..q.clone()
        };
        let only_a = cli.grep(&filtered).expect("grep");
        assert!(
            only_a.matches.iter().all(|m| m.path == "src/a.rs"),
            "{:?}",
            only_a.matches
        );

        let _ = std::fs::remove_dir_all(&repo_path);
    }

    #[test]
    fn build_grep_pathspecs_wraps_bare_terms_for_substring_matching() {
        // ワイルドカード無し＝部分一致（`.ts` や `ui` がそのまま使えるように）。
        assert_eq!(build_grep_pathspecs(Some("ui"), None), vec![":(icase)*ui*"]);
        assert_eq!(
            build_grep_pathspecs(Some(".ts"), None),
            vec![":(icase)*.ts*"]
        );
        // ワイルドカードを自分で書いた場合はそのまま尊重する。
        assert_eq!(
            build_grep_pathspecs(Some("src/*.rs"), None),
            vec![":(icase)src/*.rs"]
        );
        // 空白/カンマで複数（OR）。
        assert_eq!(
            build_grep_pathspecs(Some("ui, graph"), None),
            vec![":(icase)*ui*", ":(icase)*graph*"]
        );
        // Windows 由来の `\` は `/` に正規化する。
        assert_eq!(
            build_grep_pathspecs(Some("src\\ui"), None),
            vec![":(icase)*src/ui*"]
        );
        // 除外のみでも成立する（git 2.36 実測）。
        assert_eq!(
            build_grep_pathspecs(None, Some("test")),
            vec![":(exclude,icase)*test*"]
        );
        // 併用時は include が先、exclude が後。
        assert_eq!(
            build_grep_pathspecs(Some("src"), Some("test node_modules")),
            vec![
                ":(icase)*src*",
                ":(exclude,icase)*test*",
                ":(exclude,icase)*node_modules*",
            ]
        );
        // 空/空白のみは何も生成しない（`--` を付けずに全体検索になる）。
        assert!(build_grep_pathspecs(None, None).is_empty());
        assert!(build_grep_pathspecs(Some("   "), Some(" , ")).is_empty());
    }

    /// 実リポジトリでのパス絞り込み/除外。以前は素の pathspec を渡していたため
    /// `.ts` のような入力で 0 件になっていた（部分一致にならない）。
    #[test]
    fn grep_path_filter_and_exclude_work_on_substrings() {
        let repo_path = unique_temp_dir("grep-path-repo");
        let path_str = repo_path.to_string_lossy().into_owned();
        let cli = GitCli::new(repo_path.clone());
        cli.init(&path_str).expect("git init");
        cli.run(&["config", "user.email", "astrolabe-test@example.com"])
            .expect("email");
        cli.run(&["config", "user.name", "astrolabe-test"])
            .expect("name");

        for (dir, file) in [
            ("src/ui", "App.tsx"),
            ("src", "main.ts"),
            ("tests", "App.test.ts"),
        ] {
            std::fs::create_dir_all(repo_path.join(dir)).expect("mkdir");
            std::fs::write(repo_path.join(dir).join(file), "needle\n").expect("write");
        }
        std::fs::write(repo_path.join("README.md"), "needle\n").expect("write readme");
        cli.run(&["add", "."]).expect("add");
        cli.run(&["commit", "-m", "init"]).expect("commit");

        let base = GrepQuery {
            pattern: "needle".into(),
            regex: false,
            case_sensitive: false,
            include_untracked: true,
            path_filter: None,
            path_exclude: None,
        };
        let paths = |q: &GrepQuery| {
            let mut v: Vec<String> = cli
                .grep(q)
                .expect("grep")
                .matches
                .into_iter()
                .map(|m| m.path)
                .collect();
            v.sort();
            v
        };

        // 拡張子の部分一致が効く（以前はここが 0 件だった）。
        let by_ext = GrepQuery {
            path_filter: Some(".ts".into()),
            ..base.clone()
        };
        assert_eq!(
            paths(&by_ext),
            vec!["src/main.ts", "src/ui/App.tsx", "tests/App.test.ts"],
            ".ts は .tsx にも当たる部分一致"
        );

        // ディレクトリ名の部分一致。
        let by_dir = GrepQuery {
            path_filter: Some("ui".into()),
            ..base.clone()
        };
        assert_eq!(paths(&by_dir), vec!["src/ui/App.tsx"]);

        // 除外だけの指定。
        let excl = GrepQuery {
            path_exclude: Some("test".into()),
            ..base.clone()
        };
        assert_eq!(
            paths(&excl),
            vec!["README.md", "src/main.ts", "src/ui/App.tsx"]
        );

        // 併用: .ts に絞ってテストを除外。
        let both = GrepQuery {
            path_filter: Some(".ts".into()),
            path_exclude: Some("test".into()),
            ..base.clone()
        };
        assert_eq!(paths(&both), vec!["src/main.ts", "src/ui/App.tsx"]);

        let _ = std::fs::remove_dir_all(&repo_path);
    }

    #[test]
    fn parse_grep_skips_lines_without_line_numbers() {
        // `--` 等の区切り行や、行番号として読めない行は読み飛ばす。
        let out = "src/a.rs:12:hit one\n--\nsrc/b.rs:not-a-number:x\nsrc/c.rs:3:hit two\n";
        let res = parse_grep(out);
        assert_eq!(res.matches.len(), 2);
        assert_eq!(res.matches[0].path, "src/a.rs");
        assert_eq!(res.matches[0].line, 12);
        assert_eq!(res.matches[1].path, "src/c.rs");
        assert_eq!(res.matches[1].line, 3);
    }

    #[test]
    fn parse_grep_keeps_colons_inside_the_matched_text() {
        // 本文中のコロンで切り過ぎないこと（3分割）。
        let res = parse_grep("src/a.rs:7:let url = \"http://example.com\";\n");
        assert_eq!(res.matches.len(), 1);
        assert_eq!(res.matches[0].line, 7);
        assert_eq!(res.matches[0].text, "let url = \"http://example.com\";");
    }

    /// Stash のヘルパ: 変更を作って staged にした状態のリポジトリを用意する。
    fn stash_fixture(tag: &str, files: &[&str]) -> (PathBuf, GitCli) {
        let repo_path = unique_temp_dir(tag);
        let path_str = repo_path.to_string_lossy().into_owned();
        let cli = GitCli::new(repo_path.clone());
        cli.init(&path_str).expect("git init");
        cli.run(&["config", "user.email", "astrolabe-test@example.com"])
            .expect("set email");
        cli.run(&["config", "user.name", "astrolabe-test"])
            .expect("set name");
        for f in files {
            let p = repo_path.join(f);
            if let Some(dir) = p.parent() {
                std::fs::create_dir_all(dir).expect("mkdir");
            }
            std::fs::write(&p, "v1\n").expect("write v1");
        }
        cli.run(&["add", "."]).expect("git add");
        cli.run(&["commit", "-m", "init"]).expect("git commit");
        // 変更して index に載せる（`reset --soft` 直後と同じ「全部ステージ済み」状態）。
        for f in files {
            std::fs::write(repo_path.join(f), "v2\n").expect("write v2");
        }
        cli.run(&["add", "."]).expect("git add v2");
        (repo_path, cli)
    }

    /// paths=None は pathspec 無しの素の `git stash push` になり、変更を1つも
    /// 残さない。「成功したと言われたのに git status に残っている」の対策の核。
    #[test]
    fn stash_create_without_paths_stashes_everything() {
        let files = ["a.txt", "sub/b.txt", "sub/deep/c.txt"];
        let (repo_path, cli) = stash_fixture("stash-all-repo", &files);

        cli.stash_create(Some("all"), false, None)
            .expect("stash_create(None)");

        let status = cli.status().expect("status");
        assert!(
            status.staged.is_empty() && status.unstaged.is_empty(),
            "paths 未指定なら1つも残らない: staged={:?} unstaged={:?}",
            status.staged,
            status.unstaged
        );
        assert_eq!(cli.stashes().expect("stashes").len(), 1);

        let _ = std::fs::remove_dir_all(&repo_path);
    }

    /// paths を指定した場合は stdin 経由（--pathspec-from-file）で渡され、
    /// 指定したファイルだけが退避され、残りは手つかずで残る。
    #[test]
    fn stash_create_with_paths_stashes_only_those_paths() {
        let files = ["a.txt", "sub/b.txt", "sub/deep/c.txt"];
        let (repo_path, cli) = stash_fixture("stash-subset-repo", &files);

        // Windows 由来の `\` 区切りでも pathspec として通ること（normalize_path 経由）。
        let selected = vec!["a.txt".to_string(), "sub\\b.txt".to_string()];
        cli.stash_create(None, false, Some(&selected))
            .expect("stash_create(subset)");

        let status = cli.status().expect("status");
        let remaining: Vec<String> = status
            .staged
            .iter()
            .map(|f| f.path.replace('\\', "/"))
            .collect();
        assert_eq!(
            remaining,
            vec!["sub/deep/c.txt".to_string()],
            "選んだ2件だけ退避され、残り1件がそのまま残る"
        );

        let _ = std::fs::remove_dir_all(&repo_path);
    }

    /// 大量ファイルの扱い（実測ベースの仕様固定）。
    ///
    /// `git stash push` に pathspec を渡すと、git が内部で git サブコマンドを
    /// 引数付きで起動し直すため、`--pathspec-from-file` で標準入力から渡しても
    /// Windows のコマンドライン長上限に当たる（git 2.36 で 600 件程度が限界）。
    /// つまり件数が多いときは pathspec を使わない＝「全部」しか手が無い。
    ///
    /// このテストは (a) 大量選択時は分かりやすいエラーに翻訳されること、
    /// (b) 同じリポジトリで paths 無しなら件数に関係なく成功すること、を固定する。
    #[test]
    fn stash_create_with_too_many_paths_errors_clearly_but_all_paths_still_works() {
        // 1件あたり ~48 文字 × 1200 件 ≒ 57KB 相当。上限を確実に超える。
        let names: Vec<String> = (0..1200)
            .map(|i| format!("deeply/nested/directory/generated_file_{i:05}.txt"))
            .collect();
        let refs: Vec<&str> = names.iter().map(|s| s.as_str()).collect();
        let (repo_path, cli) = stash_fixture("stash-many-repo", &refs);

        // 同じ1200件でも add 自体は標準入力pathspecなのでコマンドライン上限に当たらない。
        cli.unstage_all().expect("prepare unstaged files");
        cli.stage(&names)
            .expect("1200 selected paths can be staged in one process");
        assert_eq!(
            cli.status().expect("status after stage").staged.len(),
            names.len()
        );

        // (a) 件数が多すぎる pathspec は失敗する。ただし MAX_PATH（core.longpaths）の
        //     案内ではなく、コマンドライン長として案内されること。
        let err = cli
            .stash_create(Some("many"), false, Some(&names))
            .expect_err("1200 件の pathspec は git 側の上限で失敗する");
        assert!(
            err.message.contains("コマンドライン"),
            "コマンドライン長として案内されるべき: {}",
            err.message
        );
        // MAX_PATH 側の案内（レジストリ操作まで指示するもの）に誤ルーティングされていないこと。
        // このメッセージは「core.longpaths は関係ない」と明示的に打ち消す形で触れるだけ。
        assert!(
            !err.message.contains("LongPathsEnabled"),
            "MAX_PATH 用の案内に誤ルーティングされている: {}",
            err.message
        );
        assert!(
            err.message.contains("関係ありません"),
            "core.longpaths は無関係だと明示すべき: {}",
            err.message
        );

        // (b) paths を渡さなければ同じ状態でも全部退避できる。
        cli.stash_create(Some("all"), false, None)
            .expect("paths 無しなら件数に関係なく成功する");
        let status = cli.status().expect("status");
        assert!(
            status.staged.is_empty() && status.unstaged.is_empty(),
            "「全部」は 1200 件でも取りこぼさない: staged={} unstaged={}",
            status.staged.len(),
            status.unstaged.len()
        );

        let _ = std::fs::remove_dir_all(&repo_path);
    }

    /// Stage all は大量 pathspec を列挙せず、入れ子の Git リポジトリも中身へ潜らない。
    #[test]
    fn stage_all_skips_unregistered_nested_git_repository() {
        let repo_path = unique_temp_dir("stage-all-nested");
        let path_str = repo_path.to_string_lossy().into_owned();
        let cli = GitCli::new(repo_path.clone());
        cli.init(&path_str).expect("outer git init");
        std::fs::write(repo_path.join("outer.txt"), "outer\n").expect("write outer");

        let nested_path = repo_path.join("vendor");
        std::fs::create_dir_all(&nested_path).expect("mkdir nested");
        let nested_str = nested_path.to_string_lossy().into_owned();
        let nested = GitCli::new(nested_path.clone());
        nested.init(&nested_str).expect("nested git init");
        nested
            .run(&["config", "user.email", "astrolabe-test@example.com"])
            .expect("email");
        nested
            .run(&["config", "user.name", "astrolabe-test"])
            .expect("name");
        std::fs::write(nested_path.join("inner.txt"), "inner\n").expect("write inner");
        nested.run(&["add", "."]).expect("nested add");
        nested
            .run(&["commit", "-m", "nested init"])
            .expect("nested commit");

        let before = cli.status().expect("status before stage all");
        assert!(before
            .unstaged
            .iter()
            .any(|change| change.path.trim_end_matches('/') == "vendor" && change.embedded_repository));

        cli.stage_all().expect("stage all");
        let index = cli.text(&["ls-files", "--stage"]).expect("index");
        assert!(
            index.lines().any(|line| line.ends_with("\touter.txt")),
            "{index}"
        );
        assert!(
            !index.lines().any(|line| line.ends_with("\tvendor")),
            "unregistered nested repo must not be staged: {index}",
        );
        assert!(
            !index.contains("vendor/inner.txt"),
            "inner files must not be staged: {index}"
        );

        cli.unstage_all().expect("unstage all before first commit");
        assert!(cli
            .text(&["ls-files"])
            .expect("index after unstage")
            .is_empty());

        let _ = std::fs::remove_dir_all(&repo_path);
    }

    #[test]
    fn psd_preview_reads_bounded_worktree_and_git_blobs() {
        let repo = unique_temp_dir("psd-preview");
        std::fs::create_dir_all(&repo).unwrap();
        let cli = GitCli::new(repo.clone());
        let workdir = ContentRef::Workdir;
        std::fs::write(repo.join("layers.PSD"), b"8BPS").unwrap();
        std::fs::write(repo.join("other.txt"), b"8BPS").unwrap();

        assert_eq!(cli.file_psd_bytes("layers.PSD", &workdir).unwrap(), b"8BPS");
        assert!(cli.file_psd_bytes("other.txt", &workdir).is_err());
        assert!(cli.file_psd_bytes("../layers.PSD", &workdir).is_err());
        cli.init(&repo.to_string_lossy()).unwrap();
        cli.run(&["-c", "core.autocrlf=false", "add", "--", "layers.PSD"])
            .unwrap();
        cli.run(&[
            "-c",
            "user.email=psd@example.com",
            "-c",
            "user.name=PSD test",
            "commit",
            "-qm",
            "PSD",
        ])
        .unwrap();
        std::fs::write(repo.join("layers.PSD"), b"worktree").unwrap();
        assert_eq!(
            cli.file_psd_bytes("layers.PSD", &ContentRef::Index)
                .unwrap(),
            b"8BPS"
        );
        assert_eq!(
            cli.file_psd_bytes("layers.PSD", &ContentRef::Commit { id: "HEAD".into() })
                .unwrap(),
            b"8BPS"
        );
        assert_eq!(
            cli.file_psd_bytes("layers.PSD", &workdir).unwrap(),
            b"worktree"
        );

        let large_path = repo.join("large.psd");
        let large = std::fs::File::create(&large_path).unwrap();
        let sample_size = 33 * 1024 * 1024;
        large.set_len(sample_size).unwrap();
        drop(large);
        assert_eq!(
            cli.file_psd_bytes("large.psd", &workdir).unwrap().len(),
            sample_size as usize
        );
        cli.run(&["-c", "core.autocrlf=false", "add", "--", "large.psd"])
            .unwrap();
        assert_eq!(
            cli.file_psd_bytes("large.psd", &ContentRef::Index)
                .unwrap()
                .len(),
            sample_size as usize,
        );

        let large = std::fs::OpenOptions::new()
            .write(true)
            .open(&large_path)
            .unwrap();
        large.set_len(128 * 1024 * 1024 + 1).unwrap();
        drop(large);
        assert!(cli.file_psd_bytes("large.psd", &workdir).is_err());
        let _ = std::fs::remove_dir_all(repo);
    }

    #[test]
    fn file_size_and_limited_read_do_not_load_past_the_workdir_limit() {
        let repo_path = unique_temp_dir("file-size");
        std::fs::create_dir_all(&repo_path).unwrap();
        std::fs::write(repo_path.join("large.bin"), vec![7_u8; 32]).unwrap();
        let cli = GitCli::new(repo_path.clone());

        assert_eq!(
            cli.file_size("large.bin", &ContentRef::Workdir).unwrap(),
            32
        );
        assert!(cli
            .content_bytes_limited("large.bin", &ContentRef::Workdir, 16)
            .unwrap()
            .is_none());
        assert_eq!(
            cli.content_bytes_limited("large.bin", &ContentRef::Workdir, 32)
                .unwrap()
                .unwrap()
                .len(),
            32
        );

        let _ = std::fs::remove_dir_all(&repo_path);
    }

    /// 初回コミット前のリポジトリで unstage できること。
    /// `git restore --staged` は戻す先の HEAD が無く `fatal: could not resolve HEAD` で
    /// 失敗するため、`git rm --cached` にフォールバックする（作業ツリーのファイルは残す）。
    #[test]
    fn unstage_before_first_commit_falls_back_to_rm_cached() {
        let repo_path = unique_temp_dir("unstage-nohead");
        let path_str = repo_path.to_string_lossy().into_owned();
        let cli = GitCli::new(repo_path.clone());
        cli.init(&path_str).expect("git init");
        cli.run(&["config", "user.email", "astrolabe-test@example.com"])
            .expect("email");
        cli.run(&["config", "user.name", "astrolabe-test"])
            .expect("name");

        // 初回コミットを作らずにステージだけする（雑に init した直後の状態）。
        std::fs::create_dir_all(repo_path.join("sub")).expect("mkdir");
        std::fs::write(repo_path.join("f.txt"), "a\n").expect("write f");
        std::fs::write(repo_path.join("sub/g.txt"), "b\n").expect("write g");
        cli.stage(&["f.txt".to_string(), "sub".to_string()])
            .expect("stage");

        let before = cli.status().expect("status");
        assert_eq!(
            before.staged.len(),
            2,
            "2件がステージ済み: {:?}",
            before.staged
        );

        // ここが以前 `could not resolve HEAD` で落ちていた。
        cli.unstage(&["f.txt".to_string(), "sub".to_string()])
            .expect("初回コミット前でも unstage できる");

        let after = cli.status().expect("status");
        assert!(
            after.staged.is_empty(),
            "ステージが空になる: {:?}",
            after.staged
        );
        // 作業ツリーのファイルは消えず、未追跡として残る。
        assert!(repo_path.join("f.txt").exists(), "f.txt が消えていない");
        assert!(
            repo_path.join("sub/g.txt").exists(),
            "sub/g.txt が消えていない"
        );
        assert!(
            after
                .unstaged
                .iter()
                .any(|f| f.path.replace('\\', "/").starts_with("f.txt")),
            "未追跡として見える: {:?}",
            after.unstaged
        );

        let _ = std::fs::remove_dir_all(&repo_path);
    }

    #[test]
    fn staged_file_sizes_returns_each_index_blob_size() {
        let repo_path = unique_temp_dir("staged-file-sizes");
        let path_str = repo_path.to_string_lossy().into_owned();
        let cli = GitCli::new(repo_path.clone());
        cli.init(&path_str).expect("git init");
        std::fs::write(repo_path.join("small.txt"), "abc").expect("write small");
        std::fs::write(repo_path.join("large.bin"), vec![7_u8; 2_048]).expect("write large");
        cli.stage(&["small.txt".to_string(), "large.bin".to_string()])
            .expect("stage");

        let sizes = cli.staged_file_sizes().expect("staged file sizes");
        assert_eq!(sizes.len(), 2);
        assert_eq!(sizes.iter().find(|entry| entry.path == "small.txt").map(|entry| entry.size), Some(3));
        assert_eq!(sizes.iter().find(|entry| entry.path == "large.bin").map(|entry| entry.size), Some(2_048));

        let _ = std::fs::remove_dir_all(&repo_path);
    }

    /// HEAD がある通常のリポジトリでは従来どおり `git restore --staged` が使われ、
    /// 「コミット済みの内容」まで戻る（rm --cached に落ちて追跡が外れたりしない）。
    #[test]
    fn unstage_after_first_commit_keeps_file_tracked() {
        let repo_path = unique_temp_dir("unstage-head");
        let path_str = repo_path.to_string_lossy().into_owned();
        let cli = GitCli::new(repo_path.clone());
        cli.init(&path_str).expect("git init");
        cli.run(&["config", "user.email", "astrolabe-test@example.com"])
            .expect("email");
        cli.run(&["config", "user.name", "astrolabe-test"])
            .expect("name");
        std::fs::write(repo_path.join("f.txt"), "v1\n").expect("write");
        cli.run(&["add", "."]).expect("add");
        cli.run(&["commit", "-m", "init"]).expect("commit");

        std::fs::write(repo_path.join("f.txt"), "v2\n").expect("write v2");
        cli.stage(&["f.txt".to_string()]).expect("stage");
        cli.unstage(&["f.txt".to_string()]).expect("unstage");

        let st = cli.status().expect("status");
        assert!(st.staged.is_empty(), "ステージは空: {:?}", st.staged);
        // 追跡は外れず「変更あり」として残る（未追跡になっていない＝rm --cached ではない）。
        assert!(
            st.unstaged
                .iter()
                .any(|f| f.path == "f.txt" && !matches!(f.unstaged, Some(ChangeType::Untracked))),
            "追跡されたままの変更として残る: {:?}",
            st.unstaged
        );

        let _ = std::fs::remove_dir_all(&repo_path);
    }

    /// クイックオープン（Ctrl+P）の母集団は「追跡 + 未追跡（ignore 除く）」。
    /// 未コミットの新規ファイルが検索に出てこない不具合の回帰テスト。
    #[test]
    fn list_files_includes_untracked_but_not_ignored() {
        let repo_path = unique_temp_dir("list-files-repo");
        let path_str = repo_path.to_string_lossy().into_owned();
        let cli = GitCli::new(repo_path.clone());
        cli.init(&path_str)
            .expect("git init should succeed on a fresh temp dir");
        cli.run(&["config", "user.email", "astrolabe-test@example.com"])
            .expect("set user.email");
        cli.run(&["config", "user.name", "astrolabe-test"])
            .expect("set user.name");

        // 追跡済みファイル（コミット済み）。
        std::fs::write(repo_path.join("tracked.txt"), "a").expect("write tracked");
        std::fs::write(repo_path.join(".gitignore"), "ignored.txt\n").expect("write gitignore");
        cli.run(&["add", "."]).expect("git add");
        cli.run(&["commit", "-m", "init"]).expect("git commit");

        // 未追跡（新規）ファイルと、.gitignore で無視されるファイル。
        std::fs::write(repo_path.join("brand_new.txt"), "b").expect("write untracked");
        std::fs::write(repo_path.join("ignored.txt"), "c").expect("write ignored");

        let files = cli.list_files(None).expect("list_files should succeed");

        assert!(
            files.contains(&"tracked.txt".to_string()),
            "追跡ファイルが含まれる: {files:?}"
        );
        assert!(
            files.contains(&"brand_new.txt".to_string()),
            "未追跡の新規ファイルも含まれる（Ctrl+P で開けるように）: {files:?}"
        );
        assert!(
            !files.contains(&"ignored.txt".to_string()),
            ".gitignore 対象は候補に入れない: {files:?}"
        );
        // 重複が無く、ソート済みで安定していること。
        let mut sorted = files.clone();
        sorted.sort();
        sorted.dedup();
        assert_eq!(files, sorted, "結果は重複なし・ソート済みであるべき");

        let _ = std::fs::remove_dir_all(&repo_path);
    }

    /// Explorer の「すべて」で検索・除外する母集団は git ls-files ではない。
    /// .gitignore 対象も表示対象に残しつつ、リポジトリメタデータだけは漏らさない。
    #[test]
    fn browse_list_files_includes_ignored_files_but_excludes_git_metadata() {
        let repo_path = unique_temp_dir("browse-list-files-repo");
        let path_str = repo_path.to_string_lossy().into_owned();
        let cli = GitCli::new(repo_path.clone());
        cli.init(&path_str)
            .expect("git init should succeed on a fresh temp dir");

        std::fs::write(repo_path.join(".gitignore"), "ignored.txt\n").expect("write gitignore");
        std::fs::write(repo_path.join("ignored.txt"), "ignored").expect("write ignored file");
        std::fs::create_dir_all(repo_path.join("outside_git")).expect("create nested dir");
        std::fs::write(repo_path.join("outside_git").join("note.txt"), "note")
            .expect("write nested file");

        let files = cli
            .browse_list_files()
            .expect("browse_list_files should read the working tree");

        assert!(
            files.contains(&"ignored.txt".to_string()),
            "gitignore 対象も Explorer のすべてには含める: {files:?}"
        );
        assert!(
            files.contains(&"outside_git/note.txt".to_string()),
            "入れ子の実ファイルも含める: {files:?}"
        );
        assert!(
            !files.iter().any(|path| path == ".git" || path.starts_with(".git/")),
            ".git の中身を Explorer に出さない: {files:?}"
        );

        let _ = std::fs::remove_dir_all(&repo_path);
    }

    /// worktree 作成：ローカルブランチを指定した場合、`<path>` に linked worktree が
    /// でき、そのディレクトリ直下の `.git` はディレクトリではなくファイル（gitdir へのポインタ）
    /// になっていること（linked worktree 特有の見分け方）を確認する。
    #[test]
    fn add_worktree_creates_linked_worktree_for_local_branch() {
        let repo_path = unique_temp_dir("worktree-repo");
        let path_str = repo_path.to_string_lossy().into_owned();
        let cli = GitCli::new(repo_path.clone());
        cli.init(&path_str)
            .expect("git init should succeed on a fresh temp dir");

        // 最低1コミットと、worktree化する対象のローカルブランチを用意する。
        cli.run(&["config", "user.email", "astrolabe-test@example.com"])
            .expect("set user.email");
        cli.run(&["config", "user.name", "astrolabe-test"])
            .expect("set user.name");
        std::fs::write(repo_path.join("f.txt"), "hello").expect("write test file");
        cli.stage(&["f.txt".to_string()])
            .expect("stage should succeed");
        cli.commit(&CommitInput {
            message: "init".into(),
            amend: None,
            sign: None,
        })
        .expect("commit should succeed");
        cli.create_branch("feature-x", None)
            .expect("create_branch should succeed");

        let worktree_path = unique_temp_dir("worktree-target");
        let worktree_str = worktree_path.to_string_lossy().into_owned();
        cli.add_worktree(&worktree_str, "feature-x")
            .expect("add_worktree should succeed for an existing local branch");

        assert!(
            worktree_path.is_dir(),
            "worktree directory should exist: {worktree_str}"
        );
        assert!(
            worktree_path.join(".git").is_file(),
            "a linked worktree's `.git` should be a file (gitdir pointer), not a directory"
        );

        // worktree のディレクトリを直接消すと `<repo>/.git/worktrees/<name>` に管理情報が
        // 残る（stale worktree）。`worktree remove --force` で正規の手順で片付けてから、
        // 最後に一時リポジトリ自体も削除する。
        let _ = cli.run(&["worktree", "remove", "--force", &worktree_str]);
        let _ = std::fs::remove_dir_all(&worktree_path);
        let _ = std::fs::remove_dir_all(&repo_path);
    }

    /// worktree 作成：フルのリモート追跡 ref（"origin/<name>"）を渡した場合、detached HEAD
    /// にはならず、先頭のリモート名を落とした名前のローカルブランチが作成され、
    /// そのリモートブランチを追跡すること（cli.rs の add_worktree 実装の分岐の検証）。
    #[test]
    fn add_worktree_tracks_remote_when_given_full_remote_ref() {
        // 「リモート」役の裸リポジトリと、そこから clone した作業用リポジトリを用意する。
        let remote_path = unique_temp_dir("worktree-remote-origin");
        let remote_str = remote_path.to_string_lossy().into_owned();
        std::fs::create_dir_all(&remote_path).expect("create remote dir");
        let remote_cli = GitCli::new(remote_path.clone());
        remote_cli.init(&remote_str).expect("init remote repo");
        remote_cli
            .run(&["config", "user.email", "astrolabe-test@example.com"])
            .expect("set user.email");
        remote_cli
            .run(&["config", "user.name", "astrolabe-test"])
            .expect("set user.name");
        std::fs::write(remote_path.join("f.txt"), "hello").expect("write test file");
        remote_cli
            .stage(&["f.txt".to_string()])
            .expect("stage should succeed");
        remote_cli
            .commit(&CommitInput {
                message: "init".into(),
                amend: None,
                sign: None,
            })
            .expect("commit should succeed");
        remote_cli
            .create_branch("feature-y", None)
            .expect("create_branch should succeed");

        let local_path = unique_temp_dir("worktree-local-clone");
        let local_str = local_path.to_string_lossy().into_owned();
        let local_cli = GitCli::new(local_path.clone());
        local_cli
            .clone_repo(&CloneOptions {
                url: remote_str.clone(),
                path: local_str.clone(),
                sparse: None,
                depth: None,
                recursive: None,
            })
            .expect("clone should succeed");

        let worktree_path = unique_temp_dir("worktree-remote-target");
        let worktree_str = worktree_path.to_string_lossy().into_owned();
        local_cli
            .add_worktree(&worktree_str, "origin/feature-y")
            .expect("add_worktree should succeed for a full remote-tracking ref");

        assert!(
            worktree_path.is_dir(),
            "worktree directory should exist: {worktree_str}"
        );
        assert!(
            worktree_path.join(".git").is_file(),
            "a linked worktree's `.git` should be a file (gitdir pointer), not a directory"
        );

        // 新しく作られたローカルブランチが detached ではなく "feature-y" という名前で
        // origin/feature-y を追跡していること。
        let worktree_cli = GitCli::new(worktree_path.clone());
        let branch_name = worktree_cli
            .text(&["symbolic-ref", "--short", "-q", "HEAD"])
            .expect("worktree should be on a real branch, not detached HEAD");
        assert_eq!(branch_name.trim(), "feature-y");
        let upstream = worktree_cli
            .text(&["rev-parse", "--abbrev-ref", "feature-y@{upstream}"])
            .expect("feature-y should have an upstream set");
        assert_eq!(upstream.trim(), "origin/feature-y");

        let _ = local_cli.run(&["worktree", "remove", "--force", &worktree_str]);
        let _ = std::fs::remove_dir_all(&worktree_path);
        let _ = std::fs::remove_dir_all(&local_path);
        let _ = std::fs::remove_dir_all(&remote_path);
    }
}
