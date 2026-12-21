//! Filesystem-only workspace support.
//!
//! This module deliberately never invokes Git.  It is used for folders and files
//! opened outside a repository (and is also safe when Git is not installed).
use crate::domain::{ContentRef, DirEntry, FileContent, GrepMatch, GrepQuery, GrepResult};
use crate::git::{GitError, GitErrorKind, GitResult, GitService};
use crate::local_files::LocalFiles;
use regex::RegexBuilder;
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

const BINARY_SNIFF_LEN: usize = 8000;
const GREP_MAX_RESULTS: usize = 2000;
const GREP_MAX_PER_FILE: usize = 50;
const GREP_LINE_CAP: usize = 400;

fn local_error(error: impl std::fmt::Display) -> GitError {
    GitError {
        kind: GitErrorKind::Unknown,
        message: "ファイルまたはフォルダを読み込めませんでした。".into(),
        raw: Some(error.to_string()),
        actions: vec![],
    }
}

fn unsupported_reference(reference: &ContentRef) -> GitError {
    GitError {
        kind: GitErrorKind::Unknown,
        message: "ローカルファイルでは作業ツリーの内容だけを参照できます。".into(),
        raw: Some(format!("unsupported local reference: {reference:?}")),
        actions: vec![],
    }
}

fn ensure_workdir(reference: &ContentRef) -> GitResult<()> {
    if matches!(reference, ContentRef::Workdir) {
        Ok(())
    } else {
        Err(unsupported_reference(reference))
    }
}

fn looks_binary(bytes: &[u8]) -> bool {
    bytes[..bytes.len().min(BINARY_SNIFF_LEN)].contains(&0)
}

/// The result of path classification is intentionally independent from Git.
/// `parent_repo` is informational; callers must not activate a Git session for a
/// non-root folder or a single file merely because an ancestor has `.git`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum WorkspacePathKind {
    GitRoot,
    RepositorySubdir,
    NonRepository,
    SingleFile,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspacePathInfo {
    pub input_path: String,
    pub root_path: String,
    pub relative_path: Option<String>,
    pub kind: WorkspacePathKind,
    pub parent_repo: Option<String>,
}

/// Canonical root for all filesystem operations.  The root itself may be a
/// repository or a plain directory; this type never stores an untrusted path.
#[derive(Debug, Clone)]
pub struct StandaloneWorkspace {
    pub root: PathBuf,
}

impl StandaloneWorkspace {
    pub fn new(root: impl AsRef<Path>) -> std::io::Result<Self> {
        let root = root.as_ref().canonicalize()?;
        if !root.is_dir() {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                "workspace root must be a directory",
            ));
        }
        Ok(Self { root })
    }

    pub fn files(&self) -> LocalFiles<'_> {
        LocalFiles(&self.root)
    }

    pub fn classify(path: impl AsRef<Path>) -> std::io::Result<WorkspacePathInfo> {
        let input = path.as_ref().canonicalize()?;
        let is_file = input.is_file();
        let root = if is_file {
            input
                .parent()
                .ok_or_else(|| std::io::Error::new(std::io::ErrorKind::InvalidInput, "no parent"))?
                .to_path_buf()
        } else {
            input.clone()
        };
        let parent_repo = find_git_root(&root);
        let kind = if is_file {
            WorkspacePathKind::SingleFile
        } else if parent_repo.as_deref() == Some(root.as_path()) {
            WorkspacePathKind::GitRoot
        } else if parent_repo.is_some() {
            WorkspacePathKind::RepositorySubdir
        } else {
            WorkspacePathKind::NonRepository
        };
        let relative_path = is_file.then(|| {
            input
                .strip_prefix(&root)
                .ok()
                .map(|p| p.to_string_lossy().replace('\\', "/"))
                .unwrap_or_default()
        });
        Ok(WorkspacePathInfo {
            input_path: input.to_string_lossy().into_owned(),
            root_path: root.to_string_lossy().into_owned(),
            relative_path,
            kind,
            parent_repo: parent_repo.map(|p| p.to_string_lossy().into_owned()),
        })
    }

    pub fn size(&self, path: &str, reference: &ContentRef) -> GitResult<u64> {
        ensure_workdir(reference)?;
        crate::git::cli::GitCli::new(self.root.clone()).file_size(path, reference)
    }

    pub fn list_dir(&self, path: &str) -> GitResult<Vec<DirEntry>> {
        self.files().list_dir(path).map_err(local_error)
    }

    pub fn list_files(&self) -> GitResult<Vec<String>> {
        self.files().list_files().map_err(local_error)
    }

    pub fn content(&self, path: &str, reference: &ContentRef) -> GitResult<FileContent> {
        ensure_workdir(reference)?;
        crate::git::cli::GitCli::new(self.root.clone()).file_content(path, reference)
    }

    pub fn content_force_text(&self, path: &str, reference: &ContentRef) -> GitResult<FileContent> {
        ensure_workdir(reference)?;
        crate::git::cli::GitCli::new(self.root.clone()).file_content_force_text(path, reference)
    }

    pub fn data_url(&self, path: &str, reference: &ContentRef) -> GitResult<Option<String>> {
        ensure_workdir(reference)?;
        crate::git::cli::GitCli::new(self.root.clone()).file_data_url(path, reference)
    }

    pub fn psd_bytes(&self, path: &str, reference: &ContentRef) -> GitResult<Vec<u8>> {
        ensure_workdir(reference)?;
        crate::git::cli::GitCli::new(self.root.clone()).file_psd_bytes(path, reference)
    }

    pub fn write_text(&self, path: &str, content: &str) -> GitResult<()> {
        self.files().write_text(path, content).map_err(local_error)
    }

    pub fn grep(&self, query: &GrepQuery, cancel: Option<&AtomicBool>) -> GitResult<GrepResult> {
        let pattern = query.pattern.trim();
        if pattern.is_empty() {
            return Ok(GrepResult {
                matches: vec![],
                truncated: false,
            });
        }
        let regex = if query.regex {
            Some(
                RegexBuilder::new(pattern)
                    .case_insensitive(!query.case_sensitive)
                    .build()
                    .map_err(local_error)?,
            )
        } else {
            None
        };
        let needle = (!query.regex).then(|| {
            if query.case_sensitive {
                pattern.to_string()
            } else {
                pattern.to_lowercase()
            }
        });
        let includes = path_terms(query.path_filter.as_deref())?;
        let excludes = path_terms(query.path_exclude.as_deref())?;
        let mut matches = Vec::new();
        let mut truncated = false;
        for path in self.files().list_files().map_err(local_error)? {
            if cancel.is_some_and(|c| c.load(Ordering::Relaxed)) {
                return Err(GitError {
                    kind: GitErrorKind::Canceled,
                    message: "操作をキャンセルしました。".into(),
                    raw: None,
                    actions: vec![],
                });
            }
            if !includes.is_empty() && !includes.iter().any(|p| p.is_match(&path)) {
                continue;
            }
            if excludes.iter().any(|p| p.is_match(&path)) {
                continue;
            }
            // A locked, removed or out-of-root linked file must not cancel the whole search.
            let Ok(Some(bytes)) = self.files().read_limited(&path, 10 * 1024 * 1024) else {
                continue;
            };
            if looks_binary(&bytes) {
                continue;
            }
            let text = String::from_utf8_lossy(&bytes);
            let mut per_file = 0usize;
            for (idx, line) in text.lines().enumerate() {
                let found = if let Some(re) = &regex {
                    re.is_match(line)
                } else if let Some(needle) = &needle {
                    if query.case_sensitive {
                        line.contains(needle)
                    } else {
                        line.to_lowercase().contains(needle)
                    }
                } else {
                    false
                };
                if !found {
                    continue;
                }
                if matches.len() >= GREP_MAX_RESULTS || per_file >= GREP_MAX_PER_FILE {
                    truncated = true;
                    break;
                }
                matches.push(GrepMatch {
                    path: path.clone(),
                    line: (idx + 1) as u32,
                    text: line.chars().take(GREP_LINE_CAP).collect(),
                });
                per_file += 1;
            }
            if matches.len() >= GREP_MAX_RESULTS {
                truncated = true;
                break;
            }
        }
        Ok(GrepResult { matches, truncated })
    }

    /// Parse a local OOXML workbook through the existing parser.  The helper in
    /// `GitCli` is explicitly Workdir-only and does not execute Git.
    pub fn spreadsheet_model(
        &self,
        path: &str,
        reference: &ContentRef,
        cancel: &AtomicBool,
    ) -> GitResult<crate::domain::SpreadsheetModel> {
        ensure_workdir(reference)?;
        crate::git::cli::GitCli::new(self.root.clone())
            .spreadsheet_model_cancelable(path, reference, cancel)
    }

    pub fn spreadsheet_part(
        &self,
        path: &str,
        reference: &ContentRef,
        part_name: &str,
        cancel: &AtomicBool,
    ) -> GitResult<Option<String>> {
        ensure_workdir(reference)?;
        crate::git::cli::GitCli::new(self.root.clone())
            .spreadsheet_part_cancelable(path, reference, part_name, cancel)
    }
}

fn workspace(root: String) -> GitResult<StandaloneWorkspace> {
    StandaloneWorkspace::new(root).map_err(local_error)
}

#[tauri::command]
pub async fn inspect_workspace(path: String) -> GitResult<WorkspacePathInfo> {
    tauri::async_runtime::spawn_blocking(move || {
        StandaloneWorkspace::classify(path).map_err(local_error)
    })
    .await
    .map_err(local_error)?
}

#[tauri::command]
pub async fn local_list_dir(root: String, rel_path: String) -> GitResult<Vec<DirEntry>> {
    tauri::async_runtime::spawn_blocking(move || workspace(root)?.list_dir(&rel_path))
        .await
        .map_err(local_error)?
}

#[tauri::command]
pub async fn local_list_files(root: String) -> GitResult<Vec<String>> {
    tauri::async_runtime::spawn_blocking(move || workspace(root)?.list_files())
        .await
        .map_err(local_error)?
}

#[tauri::command]
pub async fn local_file_size(root: String, path: String) -> GitResult<u64> {
    tauri::async_runtime::spawn_blocking(move || workspace(root)?.size(&path, &ContentRef::Workdir))
        .await
        .map_err(local_error)?
}

#[tauri::command]
pub async fn local_file_content(
    root: String,
    path: String,
    force_text: bool,
) -> GitResult<FileContent> {
    tauri::async_runtime::spawn_blocking(move || {
        let workspace = workspace(root)?;
        if force_text {
            workspace.content_force_text(&path, &ContentRef::Workdir)
        } else {
            workspace.content(&path, &ContentRef::Workdir)
        }
    })
    .await
    .map_err(local_error)?
}

#[tauri::command]
pub async fn local_file_data_url(root: String, path: String) -> GitResult<Option<String>> {
    tauri::async_runtime::spawn_blocking(move || {
        workspace(root)?.data_url(&path, &ContentRef::Workdir)
    })
    .await
    .map_err(local_error)?
}

#[tauri::command]
pub async fn local_file_psd_bytes(root: String, path: String) -> GitResult<tauri::ipc::Response> {
    tauri::async_runtime::spawn_blocking(move || {
        workspace(root)?.psd_bytes(&path, &ContentRef::Workdir)
    })
    .await
    .map_err(local_error)?
    .map(tauri::ipc::Response::new)
}

#[tauri::command]
pub async fn local_write_file(root: String, path: String, content: String) -> GitResult<()> {
    tauri::async_runtime::spawn_blocking(move || workspace(root)?.write_text(&path, &content))
        .await
        .map_err(local_error)?
}

#[tauri::command]
pub async fn local_grep(
    state: tauri::State<'_, crate::commands::AppState>,
    root: String,
    query: GrepQuery,
    job_id: String,
) -> GitResult<GrepResult> {
    let cancel = state.jobs.start(job_id.clone());
    let result =
        tauri::async_runtime::spawn_blocking(move || workspace(root)?.grep(&query, Some(&cancel)))
            .await;
    state.jobs.finish(&job_id);
    result.map_err(local_error)?
}

#[tauri::command]
pub async fn local_spreadsheet_model(
    state: tauri::State<'_, crate::commands::AppState>,
    root: String,
    path: String,
    job_id: String,
) -> GitResult<crate::domain::SpreadsheetModel> {
    let cancel = state.jobs.start(job_id.clone());
    let result = tauri::async_runtime::spawn_blocking(move || {
        workspace(root)?.spreadsheet_model(&path, &ContentRef::Workdir, &cancel)
    })
    .await;
    state.jobs.finish(&job_id);
    result.map_err(local_error)?
}

#[tauri::command]
pub async fn local_spreadsheet_part(
    state: tauri::State<'_, crate::commands::AppState>,
    root: String,
    path: String,
    part_name: String,
    job_id: String,
) -> GitResult<Option<String>> {
    let cancel = state.jobs.start(job_id.clone());
    let result = tauri::async_runtime::spawn_blocking(move || {
        workspace(root)?.spreadsheet_part(&path, &ContentRef::Workdir, &part_name, &cancel)
    })
    .await;
    state.jobs.finish(&job_id);
    result.map_err(local_error)?
}

fn find_git_root(start: &Path) -> Option<PathBuf> {
    let mut current = start;
    loop {
        if current.join(".git").exists() {
            return Some(current.to_path_buf());
        }
        current = current.parent()?;
    }
}

// Compile path filters once per search rather than allocating a matching table per file.
fn path_terms(value: Option<&str>) -> GitResult<Vec<regex::Regex>> {
    value
        .unwrap_or("")
        .split([' ', '\t', ','])
        .filter(|term| !term.is_empty())
        .map(|term| {
            let mut pattern = regex::escape(&term.replace('\\', "/"));
            if term.contains(['*', '?']) {
                pattern = format!("^{}$", pattern.replace(r"\*", ".*").replace(r"\?", "."));
            }
            RegexBuilder::new(&pattern)
                .case_insensitive(true)
                .build()
                .map_err(local_error)
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_root(label: &str) -> PathBuf {
        std::env::temp_dir().join(format!(
            "astrolabe-standalone-{label}-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ))
    }

    #[test]
    fn classifies_repo_root_subdirectory_plain_folder_and_file() {
        let root = temp_root("classify");
        fs::create_dir_all(root.join("repo/sub")).unwrap();
        fs::create_dir_all(root.join("plain")).unwrap();
        fs::write(root.join("repo/.git"), b"gitdir: elsewhere").unwrap();
        fs::write(root.join("repo/sub/file.txt"), b"hello").unwrap();

        let repo = StandaloneWorkspace::classify(root.join("repo")).unwrap();
        assert!(matches!(repo.kind, WorkspacePathKind::GitRoot));
        let sub = StandaloneWorkspace::classify(root.join("repo/sub")).unwrap();
        assert!(matches!(sub.kind, WorkspacePathKind::RepositorySubdir));
        assert_eq!(sub.parent_repo.as_deref(), Some(repo.root_path.as_str()));
        let plain = StandaloneWorkspace::classify(root.join("plain")).unwrap();
        assert!(matches!(plain.kind, WorkspacePathKind::NonRepository));
        let file = StandaloneWorkspace::classify(root.join("repo/sub/file.txt")).unwrap();
        assert!(matches!(file.kind, WorkspacePathKind::SingleFile));
        assert_eq!(file.relative_path.as_deref(), Some("file.txt"));
        assert_eq!(file.parent_repo.as_deref(), Some(repo.root_path.as_str()));

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn local_reads_searches_and_writes_without_git() {
        let root = temp_root("read");
        fs::create_dir_all(root.join("nested")).unwrap();
        fs::write(root.join("nested/item.txt"), b"Alpha\nbeta Alpha\n").unwrap();
        let workspace = StandaloneWorkspace::new(&root).unwrap();
        assert_eq!(
            workspace
                .size("nested/item.txt", &ContentRef::Workdir)
                .unwrap(),
            17
        );
        assert_eq!(
            workspace
                .content("nested/item.txt", &ContentRef::Workdir)
                .unwrap()
                .text,
            "Alpha\nbeta Alpha\n"
        );
        workspace.write_text("nested/item.txt", "needle").unwrap();
        let query = GrepQuery {
            pattern: "NEEDLE".into(),
            regex: false,
            case_sensitive: false,
            include_untracked: true,
            path_filter: None,
            path_exclude: None,
        };
        let results = workspace.grep(&query, None).unwrap();
        assert_eq!(
            results
                .matches
                .iter()
                .map(|m| m.path.as_str())
                .collect::<Vec<_>>(),
            vec!["nested/item.txt"]
        );
        assert!(workspace.files().list_dir("../").is_err());
        let filtered = GrepQuery {
            pattern: "^nee.*e$".into(),
            regex: true,
            path_filter: Some("*.txt".into()),
            ..query
        };
        assert_eq!(workspace.grep(&filtered, None).unwrap().matches.len(), 1);
        assert!(workspace
            .grep(
                &GrepQuery {
                    path_exclude: Some("nested/*".into()),
                    ..filtered
                },
                None
            )
            .unwrap()
            .matches
            .is_empty());
        assert!(workspace.write_text("missing.txt", "x").is_err());
        assert!(workspace.write_text("../escape.txt", "x").is_err());
        fs::remove_dir_all(root).unwrap();
    }
}
