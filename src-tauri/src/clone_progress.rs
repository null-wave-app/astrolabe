//! §1 クローン進捗（プログレスバー付きストリーミング clone）。
//!
//! `commands::clone` はブロッキングで進捗が一切見えないため、同じ `git clone` を
//! `--progress` 付きで起動し、stderr を `\r`/`\n` 区切りの行としてパースして
//! `CloneEvent` としてストリームする。terminal.rs（`run_command` + `TerminalEvent`）と
//! 同じ Tauri Channel パターン。
//!
//! 成功後にリポジトリを「開く」処理はフロント側の責務（`Done{success:true}` を
//! 受けて既存の `openRepo(path)` フローを呼ぶ）。ここでは `AppState` には触れない。

use std::io::Read;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use serde::Serialize;

use crate::commands::AppState;
use crate::git::{build_clone_args, CloneOptions, GitError, GitErrorKind};

/// パイプから読む際のチャンクサイズ（terminal.rs と同じ）。
const CHUNK_SIZE: usize = 8192;

/// フェーズモデルの総数。(1) Counting/Compressing（remote 側）→ (2) Receiving objects →
/// (3) Resolving deltas（+ 末尾の Updating files も同じ枠に含める）の 3 フェーズ。
const PHASE_TOTAL: u8 = 3;

/// フロントへ送るストリーミングイベント。`src/domain/clone.ts` の TS 側 union と対応させる。
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum CloneEvent {
    /// 既知のフェーズとしてパースできた行。
    ///
    /// ⚠️ enum レベルの `rename_all = "camelCase"` は variant 名（Progress→"progress"）にしか
    /// 効かず、struct variant 内のフィールドには効かない（serde の仕様）。そのため
    /// `phase_index`/`phase_total` を camelCase 化するには、この variant 自身に
    /// `rename_all` を付ける必要がある。これが無いと JS 側は `phaseIndex`/`phaseTotal` を
    /// 受け取れず `undefined` になり、進捗ラベルが「フェーズ (undefined/undefined)」になる。
    #[serde(rename_all = "camelCase")]
    Progress {
        phase: String,
        current: u64,
        total: u64,
        percent: u8,
        phase_index: u8,
        phase_total: u8,
        /// パース元の生テキスト（UI がそのまま併記できるように）。
        raw: String,
    },
    /// パースできなかった行（フォールバック。そのまま生ログとして表示する）。
    Log { line: String },
    /// プロセス終了。
    Done { success: bool },
}

/// [`parse_progress_line`] の解析結果。
#[derive(Debug, Clone, PartialEq, Eq)]
struct ParsedProgress {
    phase: String,
    current: u64,
    total: u64,
    percent: u8,
    phase_index: u8,
}

/// 既知のフェーズ名 → `phaseIndex` の対応表。
/// 出現順: remote 側の Counting/Compressing はまとめてフェーズ1、Receiving objects が
/// フェーズ2、Resolving deltas とその後の Updating files（末尾の後始末）をフェーズ3とする。
const PHASES: &[(&str, u8)] = &[
    ("Counting objects", 1),
    ("Compressing objects", 1),
    ("Receiving objects", 2),
    ("Resolving deltas", 3),
    ("Updating files", 3),
];

/// git clone の出力 1 行（`\r`/`\n` で区切った 1 セグメント）を解析する純粋関数。
///
/// 対応する形式（`remote: ` 接頭辞は有無どちらでも可）:
/// `<Phase name>: N% (x/y)...` 例: `remote: Counting objects: 50% (10/20)`,
/// `Receiving objects: 100% (100/100), 1.00 MiB | 2.00 MiB/s, done.`
///
/// マッチしなければ `None`（呼び出し側は `CloneEvent::Log` にフォールバックする）。
fn parse_progress_line(raw: &str) -> Option<ParsedProgress> {
    let line = raw.trim();
    let line = line.strip_prefix("remote:").map(str::trim_start).unwrap_or(line);

    for (name, phase_index) in PHASES {
        let Some(rest) = line.strip_prefix(name) else { continue };
        // ここまでで前方一致したのが `name` の直後に別の単語が続くだけ（誤マッチ）の
        // ケースを弾くため、次に `:` が来ることを確認する。
        let Some(rest) = rest.strip_prefix(':').map(str::trim_start) else { continue };

        let percent_end = rest.find('%')?;
        let percent: u8 = rest[..percent_end].trim().parse().ok()?;

        let open = rest.find('(')?;
        let close_rel = rest[open..].find(')')?;
        let close = open + close_rel;
        let inner = &rest[open + 1..close];
        let (current_str, total_str) = inner.split_once('/')?;
        let current: u64 = current_str.trim().parse().ok()?;
        let total: u64 = total_str.trim().parse().ok()?;

        return Some(ParsedProgress {
            phase: (*name).to_string(),
            current,
            total,
            percent,
            phase_index: *phase_index,
        });
    }
    None
}

fn spawn_error(err: std::io::Error) -> GitError {
    GitError {
        kind: GitErrorKind::Unknown,
        message: format!("クローンの起動に失敗しました: {err}"),
        raw: Some(err.to_string()),
        actions: vec![],
    }
}

/// `git clone --progress <flags> <url> <path>` を実行し、stderr を行単位でパースして
/// `on_event` へストリームする。完了時（成功/失敗いずれも）に `Done` を送る。
///
/// 既存の `clone`（一括、進捗なし）は変更しない。こちらはモーダルのプログレスバー用の
/// 別コマンド。成功後にリポジトリを開くのはフロント側（`Done{success:true}` を受けて
/// `openRepo(path)` を呼ぶ）の責務で、ここでは `AppState` を更新しない。
///
/// キャンセル（§1）: `state.clone_cancel` を実行開始前に `false` にリセットし、その
/// `Arc` を読み取りループへ渡す。`commands::cancel_clone` がこのフラグを `true` にすると
/// ループが `child.kill()` して打ち切る（`Done{success:false}` で終わるのは失敗時と同じ）。
#[tauri::command]
pub async fn clone_with_progress(
    state: tauri::State<'_, AppState>,
    opts: CloneOptions,
    on_event: tauri::ipc::Channel<CloneEvent>,
) -> Result<(), GitError> {
    let cancel = state.jobs.start("clone".into());
    let result = tauri::async_runtime::spawn_blocking(move || run_blocking(&opts, on_event, cancel))
        .await
        .expect("clone task panicked");
    state.jobs.finish("clone");
    result
}

fn run_blocking(
    opts: &CloneOptions,
    on_event: tauri::ipc::Channel<CloneEvent>,
    cancel: Arc<AtomicBool>,
) -> Result<(), GitError> {
    let args = build_clone_args(opts, true);

    let mut cmd = Command::new("git");
    cmd.args(&args)
        // 認証プロンプトで固まらないようにする（terminal.rs / exec.rs と同じ方針）。
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());

    // Windows でコンソール窓が一瞬開くのを抑止する（terminal.rs / exec.rs と同じ）。
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }

    let mut child = cmd.spawn().map_err(spawn_error)?;
    let mut stderr = child.stderr.take().expect("stderr was piped");

    // git は進捗更新を `\r` で行内上書きし、フェーズ確定時のみ `\n` を送る。
    // チャンク境界は `\r`/`\n` と一致しない可能性があるため、確定していない末尾は
    // `pending` に残し次のチャンクへ持ち越す。
    let mut pending = String::new();
    let mut buf = [0u8; CHUNK_SIZE];
    let mut cancelled = false;
    loop {
        match stderr.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => {
                pending.push_str(&String::from_utf8_lossy(&buf[..n]));
                while let Some(idx) = pending.find(|c| c == '\r' || c == '\n') {
                    let line: String = pending.drain(..idx).collect();
                    pending.drain(..1); // 区切り文字自体を捨てる
                    emit_line(&line, &on_event);
                }
                // git は進捗更新のたびに `\r` を吐くのでこのループは頻繁に回る。
                // ここでキャンセル要求を都度確認し、要求があればプロセスを止めて打ち切る。
                if cancel.load(Ordering::Relaxed) {
                    let _ = child.kill();
                    let _ = on_event.send(CloneEvent::Log {
                        line: "クローンをキャンセルしました".to_string(),
                    });
                    cancelled = true;
                    break;
                }
            }
            Err(_) => break,
        }
    }
    if !cancelled && !pending.trim().is_empty() {
        emit_line(&pending, &on_event);
    }

    let status = child.wait().map_err(spawn_error)?;
    let _ = on_event.send(CloneEvent::Done { success: status.success() });
    Ok(())
}

/// 1 行分を解析し、`Progress`（既知フェーズ）か `Log`（フォールバック）で送る。
/// 空行（トリム後空）は雑音になるだけなので送らない。
fn emit_line(line: &str, on_event: &tauri::ipc::Channel<CloneEvent>) {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return;
    }
    let event = match parse_progress_line(trimmed) {
        Some(p) => CloneEvent::Progress {
            phase: p.phase,
            current: p.current,
            total: p.total,
            percent: p.percent,
            phase_index: p.phase_index,
            phase_total: PHASE_TOTAL,
            raw: trimmed.to_string(),
        },
        None => CloneEvent::Log { line: trimmed.to_string() },
    };
    let _ = on_event.send(event);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_counting_objects_with_remote_prefix() {
        let p = parse_progress_line("remote: Counting objects:  50% (10/20)").unwrap();
        assert_eq!(p.phase, "Counting objects");
        assert_eq!(p.current, 10);
        assert_eq!(p.total, 20);
        assert_eq!(p.percent, 50);
        assert_eq!(p.phase_index, 1);
    }

    #[test]
    fn parses_compressing_objects_done_line() {
        let p = parse_progress_line("remote: Compressing objects: 100% (80/80), done.").unwrap();
        assert_eq!(p.phase, "Compressing objects");
        assert_eq!(p.current, 80);
        assert_eq!(p.total, 80);
        assert_eq!(p.percent, 100);
        assert_eq!(p.phase_index, 1);
    }

    #[test]
    fn parses_receiving_objects_with_speed_suffix() {
        let p = parse_progress_line(
            "Receiving objects:  62% (620/1000), 1.23 MiB | 456.00 KiB/s",
        )
        .unwrap();
        assert_eq!(p.phase, "Receiving objects");
        assert_eq!(p.current, 620);
        assert_eq!(p.total, 1000);
        assert_eq!(p.percent, 62);
        assert_eq!(p.phase_index, 2);
    }

    #[test]
    fn parses_resolving_deltas() {
        let p = parse_progress_line("Resolving deltas:  33% (33/100)").unwrap();
        assert_eq!(p.phase, "Resolving deltas");
        assert_eq!(p.current, 33);
        assert_eq!(p.total, 100);
        assert_eq!(p.percent, 33);
        assert_eq!(p.phase_index, 3);
    }

    #[test]
    fn parses_updating_files_as_tail_of_final_phase() {
        let p = parse_progress_line("Updating files: 100% (10/10)").unwrap();
        assert_eq!(p.phase, "Updating files");
        assert_eq!(p.current, 10);
        assert_eq!(p.total, 10);
        assert_eq!(p.percent, 100);
        assert_eq!(p.phase_index, 3);
    }

    #[test]
    fn falls_back_to_none_on_unrelated_lines() {
        assert_eq!(parse_progress_line("Cloning into 'repo'..."), None);
        assert_eq!(parse_progress_line("remote: Enumerating objects: 100, done."), None);
        assert_eq!(parse_progress_line("fatal: repository 'x' not found"), None);
        assert_eq!(parse_progress_line(""), None);
        assert_eq!(parse_progress_line("   "), None);
    }

    #[test]
    fn falls_back_to_none_on_malformed_percent_or_fraction() {
        // % はあるが (x/y) が無い/壊れている
        assert_eq!(parse_progress_line("Receiving objects: 50%"), None);
        assert_eq!(parse_progress_line("Receiving objects: 50% (oops)"), None);
        // フェーズ名に似ているが `:` が続かない
        assert_eq!(parse_progress_line("Receiving objects soon"), None);
    }

    /// 進捗イベントの JSON が camelCase（`phaseIndex`/`phaseTotal`）で出ることを保証する回帰テスト。
    /// enum レベルの rename_all は variant フィールドに効かず、variant 自身に付けないと
    /// snake_case のまま出て JS 側が undefined を受け取り「フェーズ (undefined/undefined)」になる。
    #[test]
    fn progress_event_serializes_fields_as_camel_case() {
        let event = CloneEvent::Progress {
            phase: "Receiving objects".into(),
            current: 620,
            total: 1000,
            percent: 62,
            phase_index: 2,
            phase_total: PHASE_TOTAL,
            raw: "Receiving objects: 62% (620/1000)".into(),
        };
        let json = serde_json::to_value(&event).expect("serialize");
        assert_eq!(json["type"], "progress");
        // ここが本丸: snake_case ではなく camelCase のキーで出ること。
        assert_eq!(json["phaseIndex"], 2);
        assert_eq!(json["phaseTotal"], PHASE_TOTAL);
        assert!(json.get("phase_index").is_none(), "snake_case キーが残っていてはいけない");
        assert!(json.get("phase_total").is_none(), "snake_case キーが残っていてはいけない");
    }
}
