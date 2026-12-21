//! コマンド監査ログ（§12）。アプリ内部の `git` 子プロセス呼び出しを
//! 1 行 1 レコードの JSONL としてディスクに追記する（クラッシュ耐性のため即時 append）。
//!
//! ログ処理が git 実行を壊してはならないため、本モジュールの記録処理は
//! **決して panic せず、エラーも伝播しない**（パス未設定・IO 失敗は黙って握り潰す）。
#![allow(dead_code)]

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::domain::CommandLogEntry;
use regex::Regex;

thread_local! {
    static USER_OPERATION: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

/// Keep the initiating action on its blocking worker so simultaneous refreshes stay independent.
pub fn spawn_operation<F, R>(user_initiated: bool, operation: F) -> tauri::async_runtime::JoinHandle<R>
where
    F: FnOnce() -> R + Send + 'static,
    R: Send + 'static,
{
    tauri::async_runtime::spawn_blocking(move || {
        struct Restore(bool);
        impl Drop for Restore {
            fn drop(&mut self) { USER_OPERATION.set(self.0); }
        }
        let _restore = Restore(USER_OPERATION.replace(user_initiated));
        operation()
    })
}

/// ログファイルパス（`init` で一度だけ設定）。
static LOG_PATH: OnceLock<PathBuf> = OnceLock::new();

/// 追記を直列化する Mutex（複数スレッドからの同時 append 対策）。
static APPEND_LOCK: Mutex<()> = Mutex::new(());

/// ローテーション閾値（約 5 MB）。これを超えたら `<path>.1` に退避して新規開始。
const ROTATE_THRESHOLD: u64 = 5 * 1024 * 1024;

/// stderr の最大保持文字数（UTF-8 セーフに `chars().take` でカット）。
const STDERR_CAP: usize = 2000;

/// 画面操作ログの detail の最大保持文字数。
const UI_DETAIL_CAP: usize = 500;

/// ログファイルパスを一度だけ設定する（lib.rs の setup から呼ぶ）。
pub fn init(path: PathBuf) {
    let _ = LOG_PATH.set(path);
}

/// 設定済みのログファイルパス（未設定なら None）。「ログを見る」導線用。
pub fn log_path() -> Option<&'static PathBuf> {
    LOG_PATH.get()
}

/// ログの末尾を最大 `max_bytes` バイトぶん読んで文字列で返す（アプリ内で開いて見る用）。
///
/// ログは 5MB でローテーションするため、全部読ませるとエディタに渡す文字列が
/// 大きくなりすぎる。知りたいのは常に末尾（＝落ちる直前）なので末尾だけ返す。
/// 途中から切ると先頭行が壊れた JSON になるので、最初の改行までは捨てる。
pub fn read_tail(max_bytes: usize) -> String {
    let path = match LOG_PATH.get() {
        Some(p) => p,
        None => return String::new(),
    };
    let bytes = match fs::read(path) {
        Ok(b) => b,
        Err(_) => return String::new(),
    };

    // Parse only complete records within the requested tail. Never display raw
    // fragments of a truncated record, even for logs written by older builds.
    let start = bytes.len().saturating_sub(max_bytes);
    String::from_utf8_lossy(&bytes[start..])
        .lines()
        .filter_map(sanitize_log_line)
        .collect::<Vec<_>>()
        .join("\n")
}

const REDACTED: &str = "***";

/// Apply the same field names to query strings, stderr and split Git arguments.
/// No credential values are collected or kept in process-wide state.
const SECRET_FIELD: &str = r"(?:password|passwd|pass|(?:access[_-]|refresh[_-]|private[_-]|oauth[_-])?token|(?:client[_-])?secret|auth|credentials?|(?:x-)?api[-_]?key|(?:x-amz-)?signature)";
fn sensitive_key(key: &str) -> bool {
    static KEY: std::sync::LazyLock<Regex> = std::sync::LazyLock::new(|| {
        Regex::new(&format!(r"(?i)(?:^credential\.|(?:^|\.)({SECRET_FIELD}|(?:proxy-)?authorization|extraheader|(?:set-)?cookie)$)")).unwrap()
    });
    KEY.is_match(key.trim_start_matches('-'))
}

fn redact_text(text: &str) -> String {
    use std::sync::LazyLock;
    // An error message can contain several remote URLs. Match only the authority.
    static USERINFO: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r#"(?i)([a-z][a-z0-9+.-]*://)([^\s/?#"]+)@"#).unwrap()
    });
    static HEADERS: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)(\b(?:extraheader|(?:proxy-)?authorization|(?:set-)?cookie)[ \t]*[:=][ \t]*(?:(?:bearer|basic)[ \t]+)?)[^\r\n]+").unwrap()
    });
    static FIELDS: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(&format!(
            r#"(?i)(\b{SECRET_FIELD}["']?[ \t]*[:=][ \t]*)("(?:\\.|[^"\\])*"|'[^']*'|[^\s&;,'"]+)"#
        )).unwrap()
    });
    static TOKENS: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)\b(?:gh[pousr]_|github_pat_|glpat-)[a-z0-9_-]{8,}|\b(?:bearer|basic)[ \t]+[a-z0-9+/_.=-]+").unwrap()
    });
    let urls = USERINFO.replace_all(text, |m: &regex::Captures| {
        let replacement = if m[2].contains(':') { "***:***" } else { REDACTED };
        format!("{}{replacement}@", &m[1])
    });
    let headers = HEADERS.replace_all(&urls, "${1}***");
    let fields = FIELDS.replace_all(&headers, "${1}***");
    TOKENS.replace_all(&fields, REDACTED).into_owned()
}

fn mask_args(args: &[&str]) -> Vec<String> {
    let mut redact_next = false;
    args.iter().map(|arg| {
        if std::mem::take(&mut redact_next) {
            return REDACTED.to_owned();
        }
        if let Some((key, _)) = arg.split_once('=') {
            if sensitive_key(key) {
                return REDACTED.to_owned();
            }
        } else {
            redact_next = sensitive_key(arg);
        }
        redact_text(arg)
    }).collect()
}

/// 1 件の git 実行を記録する。決して panic せず、失敗は黙って握り潰す。
pub fn record(
    repo: Option<&Path>,
    args: &[&str],
    success: bool,
    exit_code: Option<i32>,
    duration_ms: u64,
    stderr: &str,
) {
    // パス未設定なら何もしない（ログ無効状態）。
    let path = match LOG_PATH.get() {
        Some(p) => p,
        None => return,
    };

    let timestamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);

    let masked_args = mask_args(args);

    let trimmed = redact_text(stderr).trim().to_string();
    let stderr_field = if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.chars().take(STDERR_CAP).collect::<String>())
    };

    let entry = CommandLogEntry {
        kind: "git".to_string(),
        user_initiated: USER_OPERATION.get(),
        timestamp,
        repo: repo.map(|p| redact_text(&p.display().to_string())),
        args: masked_args,
        success,
        exit_code,
        duration_ms,
        stderr: stderr_field,
    };

    // 以降の IO は全て握り潰す。
    let _ = append_entry(path, &entry);
}

/// 画面操作の足跡（breadcrumb）を1件記録する。webview がクラッシュすると JS 側の
/// 情報は失われるので、git 実行と同じ JSONL へ即時 append しておく。
/// 記録が本処理を壊してはならないため、`record` と同様に失敗は握り潰す。
///
/// `detail` にファイル内容や認証情報を渡してはならない（呼び出し側の責務）。
/// 長すぎる detail はここでカットする。
pub fn record_ui(kind: &str, action: &str, detail: Option<&str>, repo: Option<&str>) {
    let path = match LOG_PATH.get() {
        Some(p) => p,
        None => return,
    };

    let timestamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);

    let mut args: Vec<String> = vec![redact_text(action)];
    if let Some(d) = detail {
        let trimmed = d.trim();
        if !trimmed.is_empty() {
            args.push(redact_text(trimmed).chars().take(UI_DETAIL_CAP).collect::<String>());
        }
    }

    let entry = CommandLogEntry {
        kind: kind.to_string(),
        user_initiated: false,
        timestamp,
        repo: repo.map(redact_text),
        args,
        success: true,
        exit_code: None,
        duration_ms: 0,
        stderr: None,
    };

    let _ = append_entry(path, &entry);
}

/// 前回のセッションが正常終了マーカーを残しているかを判定してから、
/// 今回の起動マーカーを書く。戻り値 true = 前回は異常終了（クラッシュ）していた。
///
/// 判定は「ログ末尾に近い session レコードのうち、最後のものが `start` かどうか」。
/// `start` のまま `end` が来ていなければ、その回は正常終了していない。
pub fn begin_session(version: &str) -> bool {
    let dirty = last_session_was_unclean();
    record_ui("session", "start", Some(version), None);
    dirty
}

/// 正常終了マーカーを書く（ウィンドウを閉じる/終了処理から呼ぶ）。
pub fn end_session() {
    record_ui("session", "end", None, None);
}

/// ログ末尾側の session レコードを見て、最後が `start`（= `end` が来ていない）か判定する。
fn last_session_was_unclean() -> bool {
    let path = match LOG_PATH.get() {
        Some(p) => p,
        None => return false,
    };
    match fs::read_to_string(path) {
        Ok(c) => last_session_unclean_from_contents(&c),
        Err(_) => false,
    }
}

/// `last_session_was_unclean` の純粋版（ファイル IO を分離してテストできるようにしたもの）。
///
/// 末尾から遡って最初に見つかった `session` レコードだけを見る。それが `start` なら
/// 対応する `end` が書かれずに終わった＝異常終了。session レコードが1つも無い
/// （初回起動、ログ未作成）場合は false（クラッシュ扱いにしない）。
fn last_session_unclean_from_contents(contents: &str) -> bool {
    for line in contents.lines().rev() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let entry = match serde_json::from_str::<CommandLogEntry>(line) {
            Ok(e) => e,
            // 壊れた行（書き込み途中で落ちた等）は読み飛ばす。
            Err(_) => continue,
        };
        if entry.kind != "session" {
            continue;
        }
        return entry.args.first().map(|a| a == "start").unwrap_or(false);
    }
    false
}

/// 実際の追記処理（ローテーション込み）。エラーは呼び出し元で握り潰す。
fn append_entry(path: &Path, entry: &CommandLogEntry) -> std::io::Result<()> {
    let line = serde_json::to_string(entry).map_err(std::io::Error::other)?;

    let _guard = APPEND_LOCK.lock().unwrap_or_else(|e| e.into_inner());

    // サイズベースの軽量ローテーション。失敗は無視して続行。
    if let Ok(meta) = fs::metadata(path) {
        if meta.len() > ROTATE_THRESHOLD {
            let mut rotated = path.as_os_str().to_owned();
            rotated.push(".1");
            let _ = fs::rename(path, PathBuf::from(rotated));
        }
    }

    let mut file = OpenOptions::new().create(true).append(true).open(path)?;
    file.write_all(line.as_bytes())?;
    file.write_all(b"\n")?;
    Ok(())
}

/// ログファイルを読み、末尾 `limit` 件を新しい順（降順）で返す。
/// `repo` を渡すとその repo（entry.repo が一致するもの）だけに絞る（リポジトリごと表示用）。
/// パス未設定・ファイル無しなら空 vec。壊れた行はスキップする。
pub fn read_history(limit: usize, repo: Option<&str>) -> Vec<CommandLogEntry> {
    let path = match LOG_PATH.get() {
        Some(p) => p,
        None => return Vec::new(),
    };

    let contents = match fs::read_to_string(path) {
        Ok(c) => c,
        Err(_) => return Vec::new(),
    };

    let mut entries: Vec<CommandLogEntry> = contents
        .lines()
        .filter(|l| !l.trim().is_empty())
        .filter_map(|l| serde_json::from_str::<CommandLogEntry>(l).ok())
        .collect();

    // アクティブ repo でフィルタ（指定時のみ）。末尾 limit 件を取る前に絞る。
    if let Some(r) = repo {
        entries.retain(|e| e.repo.as_deref() == Some(r));
    }

    // 末尾 limit 件を新しい順で。
    if entries.len() > limit {
        entries.drain(..entries.len() - limit);
    }
    entries.into_iter().rev().map(sanitize_entry).collect()
}

/// Sanitize a parsed record from a legacy log before returning it to the UI.
fn sanitize_entry(mut entry: CommandLogEntry) -> CommandLogEntry {
    entry.repo = entry.repo.map(|repo| redact_text(&repo));
    let arg_refs: Vec<&str> = entry.args.iter().map(String::as_str).collect();
    entry.args = mask_args(&arg_refs);
    entry.stderr = entry.stderr.map(|stderr| {
        redact_text(&stderr)
            .chars()
            .take(STDERR_CAP)
            .collect::<String>()
    });
    entry
}

fn sanitize_log_line(line: &str) -> Option<String> {
    let entry = serde_json::from_str::<CommandLogEntry>(line).ok()?;
    serde_json::to_string(&sanitize_entry(entry)).ok()
}

#[cfg(test)]
mod tests {
    use super::{last_session_unclean_from_contents, mask_args, redact_text, sanitize_log_line};

    /// session レコード1行を組み立てる（`kind` 付き）。
    fn session_line(action: &str) -> String {
        format!(
            r#"{{"kind":"session","timestamp":1,"args":["{action}"],"success":true,"durationMs":0}}"#
        )
    }

    fn git_line() -> String {
        r#"{"kind":"git","timestamp":2,"args":["status"],"success":true,"durationMs":3}"#.to_string()
    }

    #[test]
    fn start_without_end_is_unclean() {
        // 起動したが終了マーカーが無い＝クラッシュ。後ろに git 実行が続いていても同じ。
        let log = format!("{}\n{}\n", session_line("start"), git_line());
        assert!(last_session_unclean_from_contents(&log));
    }

    #[test]
    fn start_then_end_is_clean() {
        let log = format!(
            "{}\n{}\n{}\n",
            session_line("start"),
            git_line(),
            session_line("end")
        );
        assert!(!last_session_unclean_from_contents(&log));
    }

    #[test]
    fn only_the_last_session_record_matters() {
        // 前回は異常終了、その後正常に起動・終了した → 直近は正常。
        let log = format!(
            "{}\n{}\n{}\n",
            session_line("start"),
            session_line("start"),
            session_line("end")
        );
        assert!(!last_session_unclean_from_contents(&log));
    }

    #[test]
    fn no_session_records_is_not_a_crash() {
        // 初回起動やログ未作成をクラッシュ扱いしない。
        assert!(!last_session_unclean_from_contents(""));
        assert!(!last_session_unclean_from_contents(&git_line()));
    }

    #[test]
    fn broken_trailing_line_is_skipped() {
        // 書き込み途中で落ちて末尾行が壊れていても、その前の session を読めること。
        let log = format!("{}\n{{\"kind\":\"git\",\"args\":[\"sta", session_line("start"));
        assert!(last_session_unclean_from_contents(&log));
    }

    #[test]
    fn legacy_lines_without_kind_default_to_git() {
        // `kind` を導入する前のログ行（kind 無し）が混ざっていても壊れず、
        // session ではなく git として扱われること。
        let legacy = r#"{"timestamp":1,"args":["status"],"success":true,"durationMs":1}"#;
        assert!(!last_session_unclean_from_contents(legacy));
        let log = format!("{}\n{}\n", session_line("start"), legacy);
        assert!(last_session_unclean_from_contents(&log));
    }

    #[test]
    fn masks_user_pass_url() {
        assert_eq!(
            redact_text("https://alice:secret@github.com/org/repo.git"),
            "https://***:***@github.com/org/repo.git"
        );
    }

    #[test]
    fn masks_token_url_without_colon() {
        assert_eq!(
            redact_text("https://ghp_abcdef123@github.com/org/repo.git"),
            "https://***@github.com/org/repo.git"
        );
    }

    #[test]
    fn leaves_plain_arg_unchanged() {
        assert_eq!(redact_text("status"), "status");
        assert_eq!(redact_text("--oneline"), "--oneline");
    }

    #[test]
    fn does_not_mangle_scp_like_ssh() {
        // scp 風 `git@host:path` は `://` が無いので触らない。
        assert_eq!(redact_text("git@github.com:org/repo.git"), "git@github.com:org/repo.git");
    }

    #[test]
    fn leaves_url_without_userinfo_unchanged() {
        assert_eq!(
            redact_text("https://github.com/org/repo.git"),
            "https://github.com/org/repo.git"
        );
    }

    #[test]
    fn masks_extraheader_and_config_values() {
        let args = [
            "-c",
            "http.extraHeader=Authorization: Bearer abc",
            "config",
            "credential.helper",
            "https://alice:secret@github.com/org/repo.git",
        ];
        assert_eq!(
            mask_args(&args),
            vec![
                "-c",
                "***",
                "config",
                "credential.helper",
                "***",
            ]
        );
    }

    #[test]
    fn masks_stderr_headers_urls_and_query_credentials() {
        let text = "fatal: unable to access 'https://alice:secret@github.com/org/repo.git?access_token=abc&x=1': Authorization: Bearer abc";
        let masked = redact_text(text);
        assert!(!masked.contains("alice") && !masked.contains("secret"));
        assert!(!masked.contains("abc"));
        assert!(masked.contains("https://***:***@github.com/org/repo.git?access_token=***&x=1"));
        assert!(masked.contains("Authorization: Bearer ***"));
    }

    #[test]
    fn masks_quoted_values_that_contain_spaces() {
        let masked = redact_text(r#"password="old value with spaces" token='another value'"#);
        assert_eq!(masked, "password=*** token=***");
    }

    #[test]
    fn sanitizes_legacy_json_lines_before_display() {
        let line = r#"{"kind":"git","timestamp":1,"args":["https://alice:secret@github.com/org/repo.git"],"success":false,"durationMs":1,"stderr":"password=old-secret"}"#;
        let masked = sanitize_log_line(line).unwrap();
        assert!(!masked.contains("old-secret"));
        assert!(!masked.contains("alice"));
        assert!(masked.contains("password=***"));
    }

    #[test]
    fn hides_secrets_with_spacing_and_legacy_split_arguments() {
        for text in ["Authorization:  Bearer  sample-value", "token = sample-value",
                     "api_key=sample-value", "Cookie: id=sample-value; other=sample-value",
                     "remote: Bearer sample-value", "private-token: sample-value"] {
            assert!(!redact_text(text).contains("sample-value"));
        }
        let line = r#"{"kind":"git","timestamp":1,"args":["config","http.extraHeader","sample-value"],"success":false,"durationMs":1}"#;
        assert!(!sanitize_log_line(line).unwrap().contains("sample-value"));
        assert!(sanitize_log_line(&line[..line.len()-1]).is_none());
    }
}
