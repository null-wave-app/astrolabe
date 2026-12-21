//! §12 P2a: 埋め込みコマンドログ / git 実行パネル（"terminal"）のバックエンド。
//!
//! これはフル PTY 実装ではない（xterm.js を使う本格ターミナルは将来項目）。
//! 「コマンドを実行し、その出力をスクロール可能なログへストリームする」だけの
//! シンプルな spawn + stream。そのため以下は仕様として動作しない:
//!   - 対話的 TUI（less / vim / git rebase -i の pager 等）… stdin を閉じているため即 EOF
//!   - 認証プロンプト（HTTPS のユーザー名/パスワード等）… GIT_TERMINAL_PROMPT=0 でブロックさせず
//!     エラーとして即返す（認証フローはこのパネルの範囲外）
use std::io::Read;
use std::path::Path;
use std::process::{Command, Stdio};

use serde::Serialize;

use crate::commands::AppState;
use crate::git::{GitError, GitErrorKind};

/// パイプから読む際のチャンクサイズ。
const CHUNK_SIZE: usize = 8192;

/// フロントへ送るストリーミングイベント。`src/domain` の TS 側 union と対応させる
/// （`{ type: "stdout", chunk }` / `{ type: "stderr", chunk }` / `{ type: "exit", code }`）。
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum TerminalEvent {
    Stdout { chunk: String },
    Stderr { chunk: String },
    Exit { code: i32 },
}

fn not_open_error() -> GitError {
    GitError {
        kind: GitErrorKind::NotARepository,
        message: "リポジトリが開かれていません。先にフォルダを開いてください。".into(),
        raw: None,
        actions: vec![],
    }
}

fn spawn_error(err: std::io::Error) -> GitError {
    GitError {
        kind: GitErrorKind::Unknown,
        message: format!("コマンドの起動に失敗しました: {err}"),
        raw: Some(err.to_string()),
        actions: vec![],
    }
}

fn bash_not_found_error() -> GitError {
    GitError {
        kind: GitErrorKind::Unknown,
        message: "git-bash（bash.exe）が見つかりませんでした。Git for Windows がインストールされているか確認してください。".into(),
        raw: None,
        actions: vec![],
    }
}

/// `cmd`/`GIT_PAGER`/`stdio`/Windows のコンソール窓抑止など、どのシェルでも共通の設定を適用する。
fn configure_common(cmd: &mut Command, repo_path: &Path) {
    cmd.current_dir(repo_path)
        // pager を無効化（git log 等が pager 待ちでブロックしないように）。
        .env("GIT_PAGER", "cat")
        .env("PAGER", "cat")
        // 認証プロンプトで固まらないようにする（認証はこのパネルの対象外）。
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    // Windows でシェル子プロセスがコンソール窓を一瞬開くのを抑止する
    // （exec.rs の git_command() と同じ CREATE_NO_WINDOW を適用）。
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
}

/// `program` を `args` で起動する。`configure_common` を適用済み。
fn spawn_with(
    repo_path: &Path,
    program: impl AsRef<std::ffi::OsStr>,
    args: &[&str],
) -> Result<std::process::Child, GitError> {
    let mut cmd = Command::new(program);
    cmd.args(args);
    configure_common(&mut cmd, repo_path);
    cmd.spawn().map_err(spawn_error)
}

/// git-bash の起動。まず PATH 上の `bash` を試し、起動に失敗した場合のみ
/// Git for Windows の既知のインストール先を順に試す。どれも見つからなければ
/// cmd へ黙ってフォールバックせず、明示的なエラーを返す（フロントにそのまま表示させる）。
fn spawn_bash(repo_path: &Path, command: &str) -> Result<std::process::Child, GitError> {
    {
        let mut cmd = Command::new("bash");
        cmd.arg("-lc").arg(command);
        configure_common(&mut cmd, repo_path);
        if let Ok(child) = cmd.spawn() {
            return Ok(child);
        }
    }

    #[cfg(windows)]
    {
        if let Some(bash_path) = resolve_bash_path() {
            return spawn_with(repo_path, bash_path, &["-lc", command]);
        }
        Err(bash_not_found_error())
    }

    #[cfg(not(windows))]
    {
        Err(bash_not_found_error())
    }
}

/// Git for Windows の既知のインストール先から `bash.exe` を探す。
/// 1. `%ProgramFiles%\Git\bin\bash.exe` / `%ProgramFiles%\Git\usr\bin\bash.exe`
/// 2. `%LOCALAPPDATA%\Programs\Git\bin\bash.exe`
/// 3. `git --exec-path`（通常 `<root>\mingw64\libexec\git-core`）から
///    インストールルートを逆算し、`bin\bash.exe` / `usr\bin\bash.exe` を試す。
#[cfg(windows)]
fn resolve_bash_path() -> Option<std::path::PathBuf> {
    use std::path::PathBuf;

    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(pf) = std::env::var("ProgramFiles") {
        candidates.push(PathBuf::from(&pf).join("Git").join("bin").join("bash.exe"));
        candidates.push(
            PathBuf::from(&pf)
                .join("Git")
                .join("usr")
                .join("bin")
                .join("bash.exe"),
        );
    }
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        candidates.push(
            PathBuf::from(&local)
                .join("Programs")
                .join("Git")
                .join("bin")
                .join("bash.exe"),
        );
    }
    for c in &candidates {
        if c.is_file() {
            return Some(c.clone());
        }
    }

    // 最終手段: `git --exec-path` からインストールルートを逆算する。
    if let Ok(out) = crate::git::exec::run_git_no_cwd(&["--exec-path"]) {
        if out.success {
            let exec_path = out.stdout_string();
            let trimmed = exec_path.lines().next().unwrap_or("").trim();
            if !trimmed.is_empty() {
                let mut root = PathBuf::from(trimmed);
                for _ in 0..3 {
                    match root.parent() {
                        Some(parent) => root = parent.to_path_buf(),
                        None => break,
                    }
                }
                let bin_bash = root.join("bin").join("bash.exe");
                if bin_bash.is_file() {
                    return Some(bin_bash);
                }
                let usr_bin_bash = root.join("usr").join("bin").join("bash.exe");
                if usr_bin_bash.is_file() {
                    return Some(usr_bin_bash);
                }
            }
        }
    }

    None
}

/// `shell` の値に応じて子プロセスを起動する。
/// - `"cmd"` → `cmd /C <command>`
/// - `"powershell"` → `powershell -NoProfile -Command <command>`
/// - `"bash"` → git-bash（解決は `spawn_bash` 参照）
/// - `"sh"` → `sh -c <command>`（unix 既定）
/// - それ以外の値 → プラットフォーム既定（Windows: cmd / それ以外: sh）
fn spawn_shell(
    repo_path: &Path,
    command: &str,
    shell: &str,
) -> Result<std::process::Child, GitError> {
    match shell {
        "cmd" => spawn_with(repo_path, "cmd", &["/C", command]),
        "powershell" => spawn_with(
            repo_path,
            "powershell",
            &["-NoProfile", "-Command", command],
        ),
        "bash" => spawn_bash(repo_path, command),
        "sh" => spawn_with(repo_path, "sh", &["-c", command]),
        _ => {
            if cfg!(windows) {
                spawn_with(repo_path, "cmd", &["/C", command])
            } else {
                spawn_with(repo_path, "sh", &["-c", command])
            }
        }
    }
}

/// 任意のシェルコマンドを現在開いているリポジトリの `repo_path` を CWD として実行し、
/// stdout/stderr を `on_event` チャンネルへ増分ストリームする。終了時に `Exit` を送る。
///
/// 実行はブロッキング（`std::process::Command` + パイプ読み取りスレッド）。既存の
/// git 呼び出し系コマンドと同様に `spawn_blocking` に載せて async ランタイムを塞がない。
#[tauri::command]
pub async fn run_command(
    state: tauri::State<'_, AppState>,
    command: String,
    shell: String,
    on_event: tauri::ipc::Channel<TerminalEvent>,
) -> Result<(), GitError> {
    let repo_path = {
        let guard = state.git.lock().unwrap();
        match &*guard {
            Some(cli) => cli.repo_path.clone(),
            None => return Err(not_open_error()),
        }
    };

    tauri::async_runtime::spawn_blocking(move || {
        run_blocking(&repo_path, &command, &shell, on_event)
    })
    .await
    .expect("terminal task panicked")
}

fn run_blocking(
    repo_path: &Path,
    command: &str,
    shell: &str,
    on_event: tauri::ipc::Channel<TerminalEvent>,
) -> Result<(), GitError> {
    // フロントが選んだシェル種別（"cmd" / "bash" / "powershell" / "sh"）に応じて子プロセスを起動する。
    let mut child = spawn_shell(repo_path, command, shell)?;

    // stdout/stderr を別スレッドで並行に読み、都度チャンネルへ送る。
    // Channel は内部 Arc で安価に clone できる。
    let stdout_channel = on_event.clone();
    let stdout_handle = child.stdout.take().map(|mut pipe| {
        std::thread::spawn(move || {
            let mut buf = [0u8; CHUNK_SIZE];
            loop {
                match pipe.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        let chunk = String::from_utf8_lossy(&buf[..n]).into_owned();
                        if stdout_channel
                            .send(TerminalEvent::Stdout { chunk })
                            .is_err()
                        {
                            break;
                        }
                    }
                    Err(_) => break,
                }
            }
        })
    });

    let stderr_channel = on_event.clone();
    let stderr_handle = child.stderr.take().map(|mut pipe| {
        std::thread::spawn(move || {
            let mut buf = [0u8; CHUNK_SIZE];
            loop {
                match pipe.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        let chunk = String::from_utf8_lossy(&buf[..n]).into_owned();
                        if stderr_channel
                            .send(TerminalEvent::Stderr { chunk })
                            .is_err()
                        {
                            break;
                        }
                    }
                    Err(_) => break,
                }
            }
        })
    });

    if let Some(h) = stdout_handle {
        let _ = h.join();
    }
    if let Some(h) = stderr_handle {
        let _ = h.join();
    }

    let status = child.wait().map_err(spawn_error)?;
    let code = status.code().unwrap_or(-1);
    let _ = on_event.send(TerminalEvent::Exit { code });

    Ok(())
}

// ── Persistent PTY sessions used by the integrated xterm.js terminal ─────────

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine as _;
use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use std::collections::HashMap;
use std::io::Write;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Condvar, Mutex};

/// Maximum data in flight from a PTY reader to xterm. xterm acknowledges a chunk only after its
/// parser has consumed it, so a noisy command cannot build an unbounded IPC queue.
const MAX_OUTPUT_IN_FLIGHT: usize = 64 * 1024;
/// Each terminal gets a bounded input queue as pastes may be much larger than normal typing.
const INPUT_QUEUE_CAPACITY: usize = 64;
const MAX_INPUT_CHUNK: usize = 64 * 1024;
const PTY_READ_CHUNK: usize = 8 * 1024;
static NEXT_SESSION_ID: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum PtyEvent {
    Output { data: String, bytes: usize },
    Exit { code: i32 },
}

/// Flow control lives beyond the reader thread because an acknowledgement arrives through a
/// separate Tauri command. Closing a session wakes readers even if xterm is no longer mounted.
#[derive(Default)]
struct OutputFlow {
    state: Mutex<OutputFlowState>,
    changed: Condvar,
}

#[derive(Default)]
struct OutputFlowState {
    in_flight: usize,
    closed: bool,
}

impl OutputFlow {
    fn acquire(&self, bytes: usize) -> bool {
        let mut state = self.state.lock().unwrap();
        while !state.closed && state.in_flight + bytes > MAX_OUTPUT_IN_FLIGHT {
            state = self.changed.wait(state).unwrap();
        }
        if state.closed {
            return false;
        }
        state.in_flight += bytes;
        true
    }

    fn acknowledge(&self, bytes: usize) {
        let mut state = self.state.lock().unwrap();
        state.in_flight = state.in_flight.saturating_sub(bytes);
        self.changed.notify_all();
    }

    fn close(&self) {
        let mut state = self.state.lock().unwrap();
        state.closed = true;
        self.changed.notify_all();
    }
}

struct ManagedPty {
    master: Box<dyn MasterPty + Send>,
    killer: Box<dyn ChildKiller + Send + Sync>,
    pid: Option<u32>,
}

#[derive(Clone)]
struct SessionEntry {
    control: Arc<Mutex<ManagedPty>>,
    input: mpsc::SyncSender<Vec<u8>>,
    flow: Arc<OutputFlow>,
}

#[derive(Default)]
struct TerminalInner {
    sessions: Mutex<HashMap<String, SessionEntry>>,
}

/// App-wide PTY registry. The CWD is part of `create` rather than read from AppState: opening or
/// switching repositories while a session starts can therefore never redirect that shell.
#[derive(Clone, Default)]
pub struct TerminalManager {
    inner: Arc<TerminalInner>,
}

impl TerminalManager {
    fn create(
        &self,
        cwd: PathBuf,
        shell: String,
        cols: u16,
        rows: u16,
        on_event: tauri::ipc::Channel<PtyEvent>,
    ) -> Result<String, GitError> {
        if !cwd.is_dir() {
            return Err(pty_error(format!(
                "ターミナルの作業フォルダーがありません: {}",
                cwd.display()
            )));
        }

        let system = native_pty_system();
        let pair = system
            .openpty(PtySize {
                rows: rows.clamp(2, 500),
                cols: cols.clamp(2, 500),
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|err| pty_error(format!("PTY を作成できませんでした: {err}")))?;

        let command = pty_command(&shell, &cwd)?;
        let mut command = command;
        command.env("TERM", "xterm-256color");
        command.env("COLORTERM", "truecolor");
        command.env("FORCE_COLOR", "1");

        // Acquire the PTY handles before spawning so a setup error cannot leave an orphan shell.
        let reader = pair
            .master
            .try_clone_reader()
            .map_err(|err| pty_error(format!("PTY の出力を読み取れませんでした: {err}")))?;
        let writer = pair
            .master
            .take_writer()
            .map_err(|err| pty_error(format!("PTY の入力を開けませんでした: {err}")))?;

        let mut child = pair
            .slave
            .spawn_command(command)
            .map_err(|err| pty_error(format!("シェルを起動できませんでした: {err}")))?;
        drop(pair.slave);

        let killer = child.clone_killer();
        let pid = child.process_id();
        let session_id = format!(
            "{}-{}",
            std::process::id(),
            NEXT_SESSION_ID.fetch_add(1, Ordering::Relaxed)
        );
        let (input_tx, input_rx) = mpsc::sync_channel::<Vec<u8>>(INPUT_QUEUE_CAPACITY);
        let flow = Arc::new(OutputFlow::default());

        self.inner.sessions.lock().unwrap().insert(
            session_id.clone(),
            SessionEntry {
                control: Arc::new(Mutex::new(ManagedPty {
                    master: pair.master,
                    killer,
                    pid,
                })),
                input: input_tx,
                flow: Arc::clone(&flow),
            },
        );

        let writer_flow = Arc::clone(&flow);
        std::thread::spawn(move || {
            let mut writer = writer;
            while let Ok(bytes) = input_rx.recv() {
                if writer.write_all(&bytes).is_err() {
                    break;
                }
            }
            writer_flow.close();
        });

        let output_flow = Arc::clone(&flow);
        let output_channel = on_event.clone();
        let output_manager = self.clone();
        let output_session_id = session_id.clone();
        let output_reader = std::thread::spawn(move || {
            pump_pty_output(
                reader,
                output_channel,
                output_flow,
                output_manager,
                output_session_id,
            );
        });

        let manager = self.clone();
        let monitor_id = session_id.clone();
        std::thread::spawn(move || {
            let code = child
                .wait()
                .map(|status| status.exit_code() as i32)
                .unwrap_or(-1);
            manager.retire_pid(&monitor_id);
            let _ = output_reader.join();
            manager.finish(&monitor_id);
            let _ = on_event.send(PtyEvent::Exit { code });
        });

        Ok(session_id)
    }

    fn write(&self, session_id: &str, data: String) -> Result<(), GitError> {
        if data.len() > MAX_INPUT_CHUNK {
            return Err(pty_error("入力が大きすぎます（64 KiB 上限）".into()));
        }
        if data.is_empty() {
            return Ok(());
        }
        let session = self
            .inner
            .sessions
            .lock()
            .unwrap()
            .get(session_id)
            .cloned()
            .ok_or_else(|| pty_error("ターミナルセッションが終了しています".into()))?;
        session
            .input
            .try_send(data.into_bytes())
            .map_err(|err| match err {
                mpsc::TrySendError::Full(_) => {
                    pty_error("入力キューがいっぱいです。少し待ってから再試行してください。".into())
                }
                mpsc::TrySendError::Disconnected(_) => {
                    pty_error("ターミナルの入力先が終了しています".into())
                }
            })
    }

    fn resize(&self, session_id: &str, cols: u16, rows: u16) -> Result<(), GitError> {
        let session = self
            .inner
            .sessions
            .lock()
            .unwrap()
            .get(session_id)
            .cloned()
            .ok_or_else(|| pty_error("ターミナルセッションが終了しています".into()))?;
        let control = session.control;
        let session = control.lock().unwrap();
        session
            .master
            .resize(PtySize {
                rows: rows.clamp(2, 500),
                cols: cols.clamp(2, 500),
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|err| pty_error(format!("ターミナルのサイズを変更できませんでした: {err}")))
    }

    fn acknowledge(&self, session_id: &str, bytes: usize) {
        let session = self.inner.sessions.lock().unwrap().get(session_id).cloned();
        if let Some(session) = session {
            session.flow.acknowledge(bytes.min(MAX_OUTPUT_IN_FLIGHT));
        }
    }

    fn close(&self, session_id: &str) {
        let session = { self.inner.sessions.lock().unwrap().remove(session_id) };
        if let Some(session) = session {
            terminate_pty(session);
        }
    }

    pub(crate) fn close_all(&self) {
        let sessions = std::mem::take(&mut *self.inner.sessions.lock().unwrap());
        for (_, session) in sessions {
            terminate_pty(session);
        }
    }

    fn finish(&self, session_id: &str) {
        let session = { self.inner.sessions.lock().unwrap().remove(session_id) };
        if let Some(session) = session {
            session.flow.close();
            // The child already exited naturally; dropping handles is enough and must not invoke
            // taskkill with a PID that the OS could already have reused.
        }
    }

    fn retire_pid(&self, session_id: &str) {
        let session = self.inner.sessions.lock().unwrap().get(session_id).cloned();
        if let Some(session) = session {
            session.control.lock().unwrap().pid = None;
        }
    }
}

fn pump_pty_output(
    mut reader: Box<dyn Read + Send>,
    channel: tauri::ipc::Channel<PtyEvent>,
    flow: Arc<OutputFlow>,
    manager: TerminalManager,
    session_id: String,
) {
    let mut buffer = [0u8; PTY_READ_CHUNK];
    loop {
        let count = match reader.read(&mut buffer) {
            Ok(0) | Err(_) => break,
            Ok(count) => count,
        };
        if !flow.acquire(count) {
            break;
        }
        let event = PtyEvent::Output {
            data: BASE64.encode(&buffer[..count]),
            bytes: count,
        };
        if channel.send(event).is_err() {
            flow.acknowledge(count);
            // A lost WebView must not leave an interactive shell orphaned. Hiding the panel does
            // not destroy its Channel, so this path represents an actual UI/session teardown.
            // ConPTY teardown may wait for its reader to drain. Never close the master on
            // this reader thread; first let the reader drop while another thread closes it.
            std::thread::spawn(move || manager.close(&session_id));
            break;
        }
    }
    flow.close();
}

fn pty_command(shell: &str, cwd: &std::path::Path) -> Result<CommandBuilder, GitError> {
    let mut command = match shell {
        "powershell" if cfg!(windows) => {
            let mut command = CommandBuilder::new("powershell.exe");
            command.args([
                "-NoLogo",
                "-NoProfile",
                "-NoExit",
                "-Command",
                "[Console]::InputEncoding = [System.Text.UTF8Encoding]::new(); [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new()",
            ]);
            command
        }
        "cmd" if cfg!(windows) => {
            let mut command = CommandBuilder::new("cmd.exe");
            command.args(["/Q", "/K", "chcp 65001 >NUL"]);
            command
        }
        "bash" => {
            #[cfg(windows)]
            let program = resolve_bash_path().unwrap_or_else(|| PathBuf::from("bash"));
            #[cfg(not(windows))]
            let program = PathBuf::from("bash");
            let mut command = CommandBuilder::new(program);
            command.args(["--login", "-i"]);
            command
        }
        "sh" | "cmd" | "powershell" => {
            CommandBuilder::new(if cfg!(windows) { "cmd.exe" } else { "sh" })
        }
        _ => CommandBuilder::new(if cfg!(windows) {
            "powershell.exe"
        } else {
            "sh"
        }),
    };
    command.cwd(cwd);
    Ok(command)
}

fn terminate_pty(entry: SessionEntry) {
    entry.flow.close();
    let mut session = entry.control.lock().unwrap();
    if let Some(pid) = session.pid {
        terminate_process_tree(pid);
    }
    let _ = session.killer.kill();
    drop(session);
}

/// On Windows the shell is often just the parent of tools launched inside the terminal. `taskkill
/// /T` terminates that process tree too; CREATE_NO_WINDOW avoids flashing a console window.
#[cfg(windows)]
fn terminate_process_tree(pid: u32) {
    use std::os::windows::process::CommandExt;
    let _ = std::process::Command::new("taskkill")
        .args(["/PID", &pid.to_string(), "/T", "/F"])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .creation_flags(0x0800_0000)
        .status();
}

#[cfg(not(windows))]
fn terminate_process_tree(_pid: u32) {
    // Closing the PTY master sends a hangup to the controlling process group. portable-pty's
    // ChildKiller then guarantees the direct shell exits if it ignored that hangup.
}

fn pty_error(message: String) -> GitError {
    GitError {
        kind: GitErrorKind::Unknown,
        raw: Some(message.clone()),
        message,
        actions: vec![],
    }
}

fn pty_task_error(err: impl std::fmt::Display) -> GitError {
    pty_error(format!("PTY タスクを完了できませんでした: {err}"))
}

#[tauri::command]
pub async fn terminal_create(
    manager: tauri::State<'_, TerminalManager>,
    repo_path: String,
    shell: String,
    cols: u16,
    rows: u16,
    on_event: tauri::ipc::Channel<PtyEvent>,
) -> Result<String, GitError> {
    let manager = manager.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        manager.create(PathBuf::from(repo_path), shell, cols, rows, on_event)
    })
    .await
    .map_err(pty_task_error)?
}

#[tauri::command]
pub fn terminal_write(
    manager: tauri::State<'_, TerminalManager>,
    session_id: String,
    data: String,
) -> Result<(), GitError> {
    manager.write(&session_id, data)
}

#[tauri::command]
pub async fn terminal_resize(
    manager: tauri::State<'_, TerminalManager>,
    session_id: String,
    cols: u16,
    rows: u16,
) -> Result<(), GitError> {
    let manager = manager.inner().clone();
    tauri::async_runtime::spawn_blocking(move || manager.resize(&session_id, cols, rows))
        .await
        .map_err(pty_task_error)?
}

#[tauri::command]
pub fn terminal_acknowledge(
    manager: tauri::State<'_, TerminalManager>,
    session_id: String,
    bytes: usize,
) {
    manager.acknowledge(&session_id, bytes);
}

#[tauri::command]
pub async fn terminal_close(
    manager: tauri::State<'_, TerminalManager>,
    session_id: String,
) -> Result<(), GitError> {
    let manager = manager.inner().clone();
    tauri::async_runtime::spawn_blocking(move || manager.close(&session_id))
        .await
        .map_err(pty_task_error)
}

#[cfg(test)]
mod pty_tests {
    use super::*;

    #[test]
    fn output_flow_applies_credit_and_close_wakes_waiter() {
        let flow = Arc::new(OutputFlow::default());
        assert!(flow.acquire(MAX_OUTPUT_IN_FLIGHT));
        let waiting_flow = Arc::clone(&flow);
        let waiter = std::thread::spawn(move || waiting_flow.acquire(1));
        std::thread::sleep(std::time::Duration::from_millis(10));
        flow.acknowledge(1);
        assert!(waiter.join().unwrap());
        flow.close();
        assert!(!flow.acquire(1));
    }

    /// Manual native roundtrip smoke test for Windows ConPTY: command execution, UTF-8 input/output,
    /// raw VT bytes, initial working directory, resize, and graceful close. Run with
    /// `cargo test --manifest-path src-tauri/Cargo.toml windows_pty_roundtrip_smoke -- --ignored`.
    #[cfg(windows)]
    #[test]
    #[ignore = "requires a live Windows ConPTY session"]
    fn windows_pty_roundtrip_smoke() {
        let cwd = std::env::current_dir().unwrap();
        let pty = native_pty_system()
            .openpty(PtySize {
                rows: 24,
                cols: 80,
                pixel_width: 0,
                pixel_height: 0,
            })
            .unwrap();
        let mut command = pty_command("powershell", &cwd).unwrap();
        command.env("TERM", "xterm-256color");
        command.env("COLORTERM", "truecolor");
        command.env("FORCE_COLOR", "1");
        let mut child = pty.slave.spawn_command(command).unwrap();
        drop(pty.slave);
        pty.master
            .resize(PtySize {
                rows: 40,
                cols: 120,
                pixel_width: 0,
                pixel_height: 0,
            })
            .unwrap();
        let mut killer = child.clone_killer();
        let pid = child.process_id();
        let mut writer = pty.master.take_writer().unwrap();
        let mut reader = pty.master.try_clone_reader().unwrap();
        let master = pty.master;
        let expected_cwd = cwd.to_string_lossy().replace('/', "\\").to_lowercase();
        let reader_expected_cwd = expected_cwd.clone();
        // The real xterm surface replies to ConPTY's initial cursor-position query.
        // Supply the same reply here because this headless smoke test has no renderer.
        writer.write_all(b"\x1b[1;1R").unwrap();
        writer
            .write_all(b"[Console]::WriteLine((Get-Location).Path)\r\n")
            .unwrap();
        writer.write_all(b"[Console]::Write(([char]27).ToString() + '[31m' + (271828 + 314159).ToString() + '[0m')\r\n").unwrap();
        writer
            .write_all("[Console]::WriteLine(\"PTY_UTF8_日本語\")\r\n".as_bytes())
            .unwrap();
        let (tx, rx) = mpsc::channel();
        let captured = Arc::new(Mutex::new(Vec::new()));
        let reader_captured = Arc::clone(&captured);
        let reader_handle = std::thread::spawn(move || {
            let mut bytes = Vec::new();
            let mut chunk = [0u8; 2048];
            while let Ok(count) = reader.read(&mut chunk) {
                if count == 0 {
                    break;
                }
                bytes.extend_from_slice(&chunk[..count]);
                *reader_captured.lock().unwrap() = bytes.clone();
                let output = String::from_utf8_lossy(&bytes);
                let normalized = output.replace('/', "\\").to_lowercase();
                if normalized.contains(&reader_expected_cwd)
                    && output.contains("585987")
                    && output.contains("PTY_UTF8_日本語")
                {
                    break;
                }
            }
            let _ = tx.send(bytes);
        });
        let bytes = match rx.recv_timeout(std::time::Duration::from_secs(12)) {
            Ok(bytes) => bytes,
            Err(error) => {
                if let Some(pid) = pid {
                    terminate_process_tree(pid);
                }
                let _ = killer.kill();
                drop(writer);
                drop(master);
                let _ = child.wait();
                panic!(
                    "ConPTY roundtrip timed out: {error}; captured: {:?}",
                    String::from_utf8_lossy(&captured.lock().unwrap())
                );
            }
        };
        let output = String::from_utf8_lossy(&bytes);
        let normalized = output.replace('/', "\\").to_lowercase();
        assert!(
            normalized.contains(&expected_cwd),
            "shell did not start in requested CWD: {output}"
        );
        assert!(
            output.contains("585987") && output.contains("\x1b["),
            "command result or VT output missing: {output}"
        );
        assert!(
            output.contains("PTY_UTF8_日本語"),
            "UTF-8 PTY roundtrip failed: {output}"
        );

        writer.write_all(b"exit\r\n").unwrap();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(4);
        loop {
            if child.try_wait().unwrap().is_some() {
                break;
            }
            if std::time::Instant::now() >= deadline {
                if let Some(pid) = pid {
                    terminate_process_tree(pid);
                }
                let _ = killer.kill();
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(25));
        }
        child.wait().unwrap();
        drop(writer);
        drop(master);
        let _ = reader_handle.join();
    }
}
