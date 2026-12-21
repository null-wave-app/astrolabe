//! External viewer plugin discovery and bounded byte loading.
//!
//! Plugin packages are deliberately boring: one directory below the app config
//! `viewers` directory, a `manifest.json`, and a self-contained `index.html`.
//! The native side never executes plugin code and never resolves a path outside
//! the canonical package/root selected by the caller.

use std::fs::{self, File};
use std::io::Read;
#[cfg(test)]
use std::io::Write;
use std::path::{Component, Path, PathBuf};

use serde::{Deserialize, Serialize};
use tauri::Manager;

use crate::commands::AppState;
use crate::domain::ContentRef;
use crate::git::cli::GitCli;
use crate::git::{GitError, GitErrorKind};

const MAX_PLUGIN_HTML_BYTES: usize = 16 * 1024 * 1024;
pub const MAX_PLUGIN_FILE_BYTES: usize = 128 * 1024 * 1024;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ViewerPlugin {
    pub id: String,
    pub name: String,
    pub api_version: u32,
    pub extensions: Vec<String>,
    pub supports: Vec<String>,
    pub entry: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Manifest {
    id: String,
    name: String,
    api_version: u32,
    #[serde(default)]
    extensions: Vec<String>,
    #[serde(default)]
    supports: Vec<String>,
    entry: String,
}

fn plugin_error(message: impl Into<String>) -> String {
    message.into()
}

fn git_error(message: impl Into<String>) -> GitError {
    GitError {
        kind: GitErrorKind::Unknown,
        message: message.into(),
        raw: None,
        actions: vec![],
    }
}

fn is_safe_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id != "."
        && id != ".."
        && !id.starts_with('.')
        && !id.ends_with('.')
        && id.bytes().all(|byte| {
            byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_' || byte == b'.'
        })
}

fn relative_file_path(path: &str) -> Result<PathBuf, String> {
    if path.is_empty() || path.contains(':') || path.as_bytes().contains(&0) {
        return Err(plugin_error("ファイルパスが不正です。"));
    }
    let path = Path::new(path);
    if path.is_absolute()
        || path
            .components()
            .any(|component| !matches!(component, Component::Normal(_) | Component::CurDir))
    {
        return Err(plugin_error("相対ファイルパスが必要です。"));
    }
    Ok(path.to_path_buf())
}

fn ensure_child(root: &Path, candidate: &Path) -> Result<PathBuf, String> {
    let root = root
        .canonicalize()
        .map_err(|_| plugin_error("ルートディレクトリを解決できません。"))?;
    let candidate = candidate
        .canonicalize()
        .map_err(|_| plugin_error("ファイルを解決できません。"))?;
    if !candidate.starts_with(&root) {
        return Err(plugin_error("ルート外のファイルは読み込めません。"));
    }
    Ok(candidate)
}

fn read_bounded(path: &Path, limit: usize) -> Result<Vec<u8>, String> {
    let file = File::open(path).map_err(|_| plugin_error("ファイルを開けません。"))?;
    let size = file
        .metadata()
        .map_err(|_| plugin_error("ファイルサイズを取得できません。"))?
        .len();
    if size > limit as u64 {
        return Err(plugin_error("ファイルが安全上限を超えています。"));
    }
    let mut bytes = Vec::new();
    file.take(limit as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| plugin_error("ファイルを読み込めません。"))?;
    if bytes.len() > limit {
        return Err(plugin_error("ファイルが安全上限を超えています。"));
    }
    Ok(bytes)
}

fn viewer_directory(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_config_dir()
        .map_err(|error| error.to_string())?
        .join("viewers"))
}

fn package_directory(app: &tauri::AppHandle, id: &str) -> Result<PathBuf, String> {
    if !is_safe_id(id) {
        return Err(plugin_error("プラグイン ID が不正です。"));
    }
    let viewers = viewer_directory(app)?;
    let viewers = viewers
        .canonicalize()
        .map_err(|_| plugin_error("プラグインディレクトリがありません。"))?;
    let package = ensure_child(&viewers, &viewers.join(id))?;
    if !package.is_dir() {
        return Err(plugin_error("プラグインディレクトリがありません。"));
    }
    Ok(package)
}

fn parse_manifest(package: &Path) -> Result<ViewerPlugin, String> {
    let manifest_path = ensure_child(package, &package.join("manifest.json"))?;
    let bytes = read_bounded(&manifest_path, 256 * 1024)?;
    let manifest: Manifest = serde_json::from_slice(&bytes)
        .map_err(|_| plugin_error("プラグインの manifest.json が不正です。"))?;
    if manifest.api_version != 1
        || !is_safe_id(&manifest.id)
        || manifest.name.trim().is_empty()
        || manifest.id
            != package
                .file_name()
                .and_then(|name| name.to_str())
                .unwrap_or("")
    {
        return Err(plugin_error("プラグイン manifest が不正です。"));
    }
    if manifest
        .supports
        .iter()
        .any(|support| support != "preview" && support != "diff")
    {
        return Err(plugin_error("プラグインの supports が不正です。"));
    }
    if manifest.entry != "index.html" {
        return Err(plugin_error("プラグインの entry は index.html 固定です。"));
    }
    Ok(ViewerPlugin {
        id: manifest.id,
        name: manifest.name,
        api_version: 1,
        extensions: manifest.extensions,
        supports: manifest.supports,
        entry: "index.html".into(),
    })
}

#[tauri::command]
pub fn list_viewer_plugins(app_handle: tauri::AppHandle) -> Result<Vec<ViewerPlugin>, String> {
    let viewers = viewer_directory(&app_handle)?;
    let viewers = match viewers.canonicalize() {
        Ok(viewers) => viewers,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error.to_string()),
    };
    let entries = match fs::read_dir(&viewers) {
        Ok(entries) => entries,
        Err(error) => return Err(error.to_string()),
    };
    let mut plugins = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if !entry.file_type().is_ok_and(|kind| kind.is_dir()) {
            continue;
        }
        // A malformed or partially copied package must not hide other viewers.
        let Ok(package) = path.canonicalize() else {
            continue;
        };
        if !package.starts_with(&viewers) {
            continue;
        }
        if let Ok(plugin) = parse_manifest(&package) {
            plugins.push(plugin);
        }
    }
    plugins.sort_by(|left, right| left.id.cmp(&right.id));
    Ok(plugins)
}

#[tauri::command]
pub fn load_viewer_plugin(app_handle: tauri::AppHandle, id: String) -> Result<String, String> {
    let package = package_directory(&app_handle, &id)?;
    let _manifest = parse_manifest(&package)?;
    let entry = ensure_child(&package, &package.join("index.html"))?;
    let bytes = read_bounded(&entry, MAX_PLUGIN_HTML_BYTES)?;
    String::from_utf8(bytes)
        .map_err(|_| plugin_error("プラグインの index.html は UTF-8 が必要です。"))
}

#[tauri::command]
pub fn viewer_plugin_directory(app_handle: tauri::AppHandle) -> Result<String, String> {
    let directory = viewer_directory(&app_handle)?;
    fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    Ok(directory.to_string_lossy().into_owned())
}

fn read_local_root(root: &str, path: &str, max_bytes: usize) -> Result<Vec<u8>, GitError> {
    let relative = relative_file_path(path).map_err(git_error)?;
    let root = Path::new(root)
        .canonicalize()
        .map_err(|_| git_error("ローカル root を解決できません。"))?;
    if !root.is_dir() {
        return Err(git_error(
            "ローカル root はディレクトリである必要があります。",
        ));
    }
    let file = ensure_child(&root, &root.join(relative)).map_err(git_error)?;
    if !file.is_file() {
        return Err(git_error("通常ファイルを指定してください。"));
    }
    read_bounded(&file, max_bytes).map_err(git_error)
}

fn canonical_path_for_compare(path: &Path) -> Option<String> {
    let canonical = path.canonicalize().ok()?;
    let normalized = canonical.to_string_lossy().replace('\\', "/");
    #[cfg(windows)]
    {
        Some(normalized.to_lowercase())
    }
    #[cfg(not(windows))]
    {
        Some(normalized)
    }
}

fn check_expected_repo(cli: &GitCli, expected_repo: Option<&str>) -> Result<(), GitError> {
    let Some(expected_repo) = expected_repo else {
        return Err(git_error("リポジトリを指定してください。"));
    };
    let actual = canonical_path_for_compare(&cli.repo_path)
        .ok_or_else(|| git_error("アクティブなリポジトリを解決できません。"))?;
    let expected = canonical_path_for_compare(Path::new(expected_repo))
        .ok_or_else(|| git_error("期待されたリポジトリを解決できません。"))?;
    if actual != expected {
        return Err(git_error("アクティブなリポジトリが切り替わっています。"));
    }
    Ok(())
}

fn validate_content_ref(reference: &ContentRef) -> Result<(), GitError> {
    match reference {
        ContentRef::Commit { id } => {
            // Keep the revision a single git revision expression.  In particular, a leading
            // dash must never be allowed to become an option to `git show`.
            if id.is_empty()
                || id.starts_with('-')
                || id
                    .bytes()
                    .any(|byte| byte.is_ascii_whitespace() || byte == 0)
                || !id.bytes().all(|byte| {
                    byte.is_ascii_alphanumeric()
                        || matches!(
                            byte,
                            b'/' | b'.' | b'_' | b'-' | b'~' | b'^' | b'@' | b'{' | b'}'
                        )
                })
            {
                return Err(git_error("Git revision が不正です。"));
            }
        }
        ContentRef::Stage { stage } if !(1..=3).contains(stage) => {
            return Err(git_error("Git stage が不正です."));
        }
        _ => {}
    }
    Ok(())
}

#[tauri::command]
pub async fn plugin_file_bytes(
    state: tauri::State<'_, AppState>,
    root: Option<String>,
    path: String,
    r#ref: ContentRef,
    expected_repo: Option<String>,
    max_bytes: u64,
) -> Result<tauri::ipc::Response, GitError> {
    let max_bytes = max_bytes.min(MAX_PLUGIN_FILE_BYTES as u64) as usize;
    let bytes = if let Some(root) = root {
        if !matches!(r#ref, ContentRef::Workdir) {
            return Err(git_error("ローカル root では Workdir ref のみ使えます。"));
        }
        tauri::async_runtime::spawn_blocking(move || read_local_root(&root, &path, max_bytes))
            .await
            .map_err(|error| git_error(error.to_string()))??
    } else {
        relative_file_path(&path).map_err(git_error)?;
        validate_content_ref(&r#ref)?;
        let cli = {
            let guard = state.git.lock().unwrap();
            guard
                .as_ref()
                .map(|cli| GitCli::new(cli.repo_path.clone()))
                .ok_or_else(|| git_error("リポジトリが開かれていません。"))?
        };
        check_expected_repo(&cli, expected_repo.as_deref())?;
        tauri::async_runtime::spawn_blocking(move || {
            cli.file_bytes_limited(&path, &r#ref, max_bytes)
        })
        .await
        .map_err(|error| git_error(error.to_string()))??
    };
    Ok(tauri::ipc::Response::new(bytes))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_absolute_parent_and_reparse_paths() {
        assert!(relative_file_path("../secret").is_err());
        assert!(relative_file_path("C:/secret").is_err());
        assert!(relative_file_path("a/../../secret").is_err());
        assert!(relative_file_path("a\\b.bin").is_ok());
        assert!(is_safe_id("astrolabe.psd-info"));
        assert!(!is_safe_id(".hidden"));
        assert!(!is_safe_id("trailing."));
    }

    #[test]
    fn bounded_reader_rejects_growth_and_large_files() {
        let path = std::env::temp_dir().join(format!(
            "astrolabe-viewer-bytes-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let mut file = File::create(&path).unwrap();
        file.write_all(b"hello").unwrap();
        drop(file);
        assert_eq!(read_bounded(&path, 5).unwrap(), b"hello");
        assert!(read_bounded(&path, 4).is_err());
        fs::remove_file(path).unwrap();
    }
}
