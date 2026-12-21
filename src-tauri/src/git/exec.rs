//! `git` バイナリの子プロセス実行ヘルパ。pager は常に無効化する。
#![allow(dead_code)]

use std::io::Write;
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::Duration;

const PATH_REPORT_MARKER: &str = "対象パス（全";

/// git コマンドの実行結果。stdout は生バイト（バイナリ内容の検出に使うため）。
#[derive(Debug)]
pub struct GitOutput {
    pub stdout: Vec<u8>,
    pub stderr: String,
    pub success: bool,
}

impl GitOutput {
    pub fn stdout_string(&self) -> String {
        String::from_utf8_lossy(&self.stdout).into_owned()
    }
}

/// Windows で git 子プロセスがコンソール窓（透明の窓）を一瞬開くのを抑止するフラグ。
/// status/log/diff 等で頻繁に git を叩くため、これが無いと窓が点滅し続ける。
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// `git` の Command を生成する共通ヘルパ。端末プロンプト無効化と、Windows での
/// コンソール窓抑止（CREATE_NO_WINDOW）を一括適用する。呼び出し側は引数だけ足す。
fn git_command() -> Command {
    let mut cmd = Command::new("git");
    // SSH の初回接続/認証プロンプトで固まらないよう端末プロンプトを無効化
    // （該当時は即失敗させ、エラー翻訳層に委ねる）。
    cmd.env("GIT_TERMINAL_PROMPT", "0");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

fn is_windows_too_long_error(error: &std::io::Error) -> bool {
    let text = error.to_string().to_lowercase();
    error.raw_os_error() == Some(206)
        || text.contains("os error 206")
        || text.contains("ファイル名または拡張子が長すぎます")
        || text.contains("filename or extension is too long")
}

/// CreateProcess の error 206 は「どれか1パス」を返さないため、プロセスへ渡した
/// pathspec を全件エラー詳細へ残す。`--` 以降だけを対象とし、Git の option/ref を
/// パスと誤表示しない。clone/init は `--` を使わないため出力先だけ補完する。
fn command_spawn_error(
    error: std::io::Error,
    repo_path: Option<&Path>,
    args: &[&str],
) -> std::io::Error {
    if !is_windows_too_long_error(&error) {
        return error;
    }

    let mut path_args: Vec<&str> = if let Some(separator) = args.iter().position(|arg| *arg == "--")
    {
        args[separator + 1..].to_vec()
    } else if matches!(args.first().copied(), Some("clone" | "init")) {
        args.last().copied().into_iter().collect()
    } else {
        Vec::new()
    };
    if path_args.is_empty() && repo_path.is_some() {
        path_args.push(".");
    }

    let mut detail = format!(
        "{}\nGitプロセス起動前にWindowsから返されたため、OSは単一の原因パスを通知していません。\n",
        error
    );
    if let Some(repo) = repo_path {
        detail.push_str(&format!("リポジトリ: {}\n", repo.display()));
    }
    let command_units = args
        .iter()
        .map(|arg| arg.encode_utf16().count() + 3)
        .sum::<usize>()
        + repo_path
            .map(|path| path.to_string_lossy().encode_utf16().count() + 6)
            .unwrap_or(0);
    detail.push_str(&format!("Git引数の概算UTF-16長: {command_units}\n"));
    detail.push_str(&format!(
        "{PATH_REPORT_MARKER}{}件・省略なし）:\n",
        path_args.len()
    ));
    for path_arg in path_args {
        let path = Path::new(path_arg);
        let absolute = if path.is_absolute() {
            path.to_path_buf()
        } else if let Some(repo) = repo_path {
            repo.join(path)
        } else {
            path.to_path_buf()
        };
        let shown = absolute.to_string_lossy();
        detail.push_str(&format!(
            "[UTF-16 {}] {}\n",
            shown.encode_utf16().count(),
            shown
        ));
    }

    std::io::Error::new(error.kind(), detail)
}

/// `git -C <repo_path> --no-pager <args>` を実行する。
pub fn run_git(repo_path: &Path, args: &[&str]) -> std::io::Result<GitOutput> {
    let started = std::time::Instant::now();
    let output = git_command()
        .arg("-C")
        .arg(repo_path)
        .arg("--no-pager")
        .args(args)
        .output()
        .map_err(|error| command_spawn_error(error, Some(repo_path), args))?;
    let duration_ms = started.elapsed().as_millis() as u64;

    let stderr = String::from_utf8_lossy(&output.stderr).into_owned();
    crate::command_log::record(
        Some(repo_path),
        args,
        output.status.success(),
        output.status.code(),
        duration_ms,
        &stderr,
    );

    Ok(GitOutput {
        stdout: output.stdout,
        stderr,
        success: output.status.success(),
    })
}

/// `run_git` のキャンセル可能版。stdout/stderr は別スレッドで読み続け、呼び出し元の
/// token が立ったら子Gitをkillする。pipe満杯による停止を避けつつ、待機中も短い間隔で
/// キャンセルを監視する。
pub fn run_git_cancelable(
    repo_path: &Path,
    args: &[&str],
    cancel: &AtomicBool,
) -> std::io::Result<GitOutput> {
    let started = std::time::Instant::now();
    let mut child = git_command()
        .arg("-C")
        .arg(repo_path)
        .arg("--no-pager")
        .args(args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| command_spawn_error(error, Some(repo_path), args))?;

    let mut stdout = child.stdout.take().expect("stdout was piped");
    let mut stderr = child.stderr.take().expect("stderr was piped");
    let stdout_reader = thread::spawn(move || {
        let mut bytes = Vec::new();
        std::io::Read::read_to_end(&mut stdout, &mut bytes).map(|_| bytes)
    });
    let stderr_reader = thread::spawn(move || {
        let mut bytes = Vec::new();
        std::io::Read::read_to_end(&mut stderr, &mut bytes).map(|_| bytes)
    });

    let (status, cancelled) = loop {
        if cancel.load(Ordering::Relaxed) {
            let _ = child.kill();
            break (child.wait()?, true);
        }
        if let Some(status) = child.try_wait()? {
            break (status, false);
        }
        thread::sleep(Duration::from_millis(10));
    };

    let stdout = stdout_reader
        .join()
        .map_err(|_| std::io::Error::other("git stdout reader panicked"))??;
    let stderr_bytes = stderr_reader
        .join()
        .map_err(|_| std::io::Error::other("git stderr reader panicked"))??;
    let stderr = String::from_utf8_lossy(&stderr_bytes).into_owned();
    let duration_ms = started.elapsed().as_millis() as u64;
    crate::command_log::record(
        Some(repo_path),
        args,
        !cancelled && status.success(),
        status.code(),
        duration_ms,
        &stderr,
    );

    if cancelled {
        return Err(std::io::Error::new(
            std::io::ErrorKind::Interrupted,
            "git operation cancelled",
        ));
    }
    Ok(GitOutput {
        stdout,
        stderr,
        success: status.success(),
    })
}

/// `git --no-pager <args>` を「現在の作業ディレクトリ」に対して実行する（`-C` を使わない）。
/// `clone` / `init` 用: クローン先/初期化先ディレクトリはコマンド実行前にまだ存在しない
/// 場合があるため、`-C <path>` で存在確認するとエラーになる。
/// Streams git stdout straight to a file instead of buffering a blob in memory.
pub fn stream_git_to_file(
    repo_path: &Path,
    args: &[&str],
    destination: &Path,
) -> std::io::Result<GitOutput> {
    let started = std::time::Instant::now();
    let mut child = git_command()
        .arg("-C")
        .arg(repo_path)
        .arg("--no-pager")
        .args(args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| command_spawn_error(error, Some(repo_path), args))?;
    let mut output = std::fs::File::create(destination)?;
    if let Some(mut stdout) = child.stdout.take() {
        std::io::copy(&mut stdout, &mut output)?;
    }
    drop(output);
    let status = child.wait_with_output()?;
    let duration_ms = started.elapsed().as_millis() as u64;
    let stderr = String::from_utf8_lossy(&status.stderr).into_owned();
    crate::command_log::record(
        Some(repo_path),
        args,
        status.status.success(),
        status.status.code(),
        duration_ms,
        &stderr,
    );
    Ok(GitOutput {
        stdout: vec![],
        stderr,
        success: status.status.success(),
    })
}

/// Streams git stdout to a file while monitoring the shared cancellation token.
pub fn stream_git_to_file_cancelable(
    repo_path: &Path,
    args: &[&str],
    destination: &Path,
    cancel: &AtomicBool,
) -> std::io::Result<GitOutput> {
    let started = std::time::Instant::now();
    let mut child = git_command()
        .arg("-C")
        .arg(repo_path)
        .arg("--no-pager")
        .args(args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| command_spawn_error(error, Some(repo_path), args))?;

    let mut stdout = child.stdout.take().expect("stdout was piped");
    let mut stderr = child.stderr.take().expect("stderr was piped");
    let destination = destination.to_path_buf();
    let stdout_reader = thread::spawn(move || {
        let mut output = std::fs::File::create(destination)?;
        std::io::copy(&mut stdout, &mut output)?;
        output.flush()
    });
    let stderr_reader = thread::spawn(move || {
        let mut bytes = Vec::new();
        std::io::Read::read_to_end(&mut stderr, &mut bytes).map(|_| bytes)
    });

    let (status, cancelled) = loop {
        if cancel.load(Ordering::Relaxed) {
            let _ = child.kill();
            break (child.wait()?, true);
        }
        if let Some(status) = child.try_wait()? {
            break (status, false);
        }
        thread::sleep(Duration::from_millis(10));
    };
    stdout_reader
        .join()
        .map_err(|_| std::io::Error::other("git file writer panicked"))??;
    let stderr_bytes = stderr_reader
        .join()
        .map_err(|_| std::io::Error::other("git stderr reader panicked"))??;
    let stderr = String::from_utf8_lossy(&stderr_bytes).into_owned();
    crate::command_log::record(
        Some(repo_path),
        args,
        !cancelled && status.success(),
        status.code(),
        started.elapsed().as_millis() as u64,
        &stderr,
    );
    if cancelled {
        return Err(std::io::Error::new(
            std::io::ErrorKind::Interrupted,
            "git operation cancelled",
        ));
    }
    Ok(GitOutput {
        stdout: vec![],
        stderr,
        success: status.success(),
    })
}
pub fn run_git_no_cwd(args: &[&str]) -> std::io::Result<GitOutput> {
    let started = std::time::Instant::now();
    let output = git_command()
        .arg("--no-pager")
        .args(args)
        .output()
        .map_err(|error| command_spawn_error(error, None, args))?;
    let duration_ms = started.elapsed().as_millis() as u64;

    let stderr = String::from_utf8_lossy(&output.stderr).into_owned();
    crate::command_log::record(
        None,
        args,
        output.status.success(),
        output.status.code(),
        duration_ms,
        &stderr,
    );

    Ok(GitOutput {
        stdout: output.stdout,
        stderr,
        success: output.status.success(),
    })
}

/// `git -C <repo_path> --no-pager <args>` を実行し、`stdin_data` を子プロセスの stdin に
/// 書き込んでからクローズする（`git apply` 等、パッチ本文を標準入力で渡すコマンド用）。
pub fn run_git_stdin(
    repo_path: &Path,
    args: &[&str],
    stdin_data: &str,
) -> std::io::Result<GitOutput> {
    let started = std::time::Instant::now();
    let mut child = git_command()
        .arg("-C")
        .arg(repo_path)
        .arg("--no-pager")
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| command_spawn_error(error, Some(repo_path), args))?;

    // stdin へ書き込んだ後に明示的にクローズ（drop）しないと、コマンドによっては
    // 入力終了を認識できず待機し続ける。
    {
        let mut stdin = child.stdin.take().expect("stdin was piped");
        stdin.write_all(stdin_data.as_bytes())?;
    }

    let output = child.wait_with_output()?;
    let duration_ms = started.elapsed().as_millis() as u64;

    let stderr = String::from_utf8_lossy(&output.stderr).into_owned();
    crate::command_log::record(
        Some(repo_path),
        args,
        output.status.success(),
        output.status.code(),
        duration_ms,
        &stderr,
    );

    Ok(GitOutput {
        stdout: output.stdout,
        stderr,
        success: output.status.success(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicBool;

    #[test]
    fn error_206_reports_every_pathspec_without_omission() {
        let repo = Path::new(r"C:\work\repo");
        let paths: Vec<String> = (0..1200).map(|i| format!("dir/file-{i}.txt")).collect();
        let mut owned = vec!["add".to_string(), "--".to_string()];
        owned.extend(paths.iter().cloned());
        let args: Vec<&str> = owned.iter().map(String::as_str).collect();
        let wrapped =
            command_spawn_error(std::io::Error::from_raw_os_error(206), Some(repo), &args);
        let text = wrapped.to_string();

        assert!(text.contains("対象パス（全1200件・省略なし）"));
        for path in paths {
            assert!(text.contains(&path), "missing path: {path}");
        }
    }

    #[test]
    fn cancelable_git_stops_when_token_is_already_cancelled() {
        let cancel = AtomicBool::new(true);
        let error = run_git_cancelable(Path::new("."), &["status", "--porcelain"], &cancel)
            .expect_err("cancelled command must not return a result");
        assert_eq!(error.kind(), std::io::ErrorKind::Interrupted);
    }
}
