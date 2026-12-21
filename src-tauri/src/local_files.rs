//! Read-only filesystem access shared by local folders and working trees.
use crate::domain::DirEntry;
use std::fs;
use std::io::{self, Read};
use std::path::{Component, Path, PathBuf};

pub(crate) struct LocalFiles<'a>(pub &'a Path);

impl LocalFiles<'_> {
    pub fn resolve(&self, relative: &str) -> io::Result<PathBuf> {
        let path = Path::new(relative);
        if path
            .components()
            .any(|c| !matches!(c, Component::Normal(_) | Component::CurDir))
        {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "relative path required",
            ));
        }
        let root = self.0.canonicalize()?;
        let full = root.join(path).canonicalize()?;
        if !full.starts_with(&root) {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "path outside workspace",
            ));
        }
        Ok(full)
    }

    pub fn size(&self, path: &str) -> io::Result<u64> {
        let metadata = self.resolve(path)?.metadata()?;
        Ok(if metadata.is_dir() { 0 } else { metadata.len() })
    }

    pub fn read_limited(&self, path: &str, limit: usize) -> io::Result<Option<Vec<u8>>> {
        let full = self.resolve(path)?;
        let file = fs::File::open(full)?;
        if file.metadata()?.len() > limit as u64 {
            return Ok(None);
        }
        let mut bytes = Vec::new();
        // The file may grow after metadata was read.
        file.take((limit as u64).saturating_add(1))
            .read_to_end(&mut bytes)?;
        Ok((bytes.len() <= limit).then_some(bytes))
    }

    pub fn list_dir(&self, relative: &str) -> io::Result<Vec<DirEntry>> {
        let dir = self.resolve(relative)?;
        let at_root = relative.is_empty() || relative == ".";
        let mut entries = Vec::new();
        for item in fs::read_dir(dir)?.flatten() {
            let name = item.file_name().to_string_lossy().into_owned();
            if at_root && name == ".git" {
                continue;
            }
            let is_dir = item.file_type().is_ok_and(|kind| kind.is_dir());
            entries.push(DirEntry { name, is_dir });
        }
        entries.sort_by(|a, b| {
            b.is_dir
                .cmp(&a.is_dir)
                .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
                .then_with(|| a.name.cmp(&b.name))
        });
        Ok(entries)
    }

    pub fn list_files(&self) -> io::Result<Vec<String>> {
        fn collect(root: &Path, dir: &Path, paths: &mut Vec<String>) -> io::Result<()> {
            for item in fs::read_dir(dir)?.flatten() {
                let path = item.path();
                if dir == root && item.file_name() == ".git" {
                    continue;
                }
                if item.file_type().is_ok_and(|kind| kind.is_dir()) {
                    // Keep searching accessible siblings when a child cannot be read.
                    let _ = collect(root, &path, paths);
                } else if let Ok(rel) = path.strip_prefix(root) {
                    paths.push(rel.to_string_lossy().replace('\\', "/"));
                }
            }
            Ok(())
        }
        let mut paths = Vec::new();
        collect(self.0, self.0, &mut paths)?;
        paths.sort();
        Ok(paths)
    }

    pub fn write_text(&self, relative: &str, content: &str) -> io::Result<()> {
        let full = self.resolve(relative)?;
        if !full.is_file() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "existing regular file required",
            ));
        }
        std::fs::write(full, content)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_plain_directory_without_git_and_respects_root_and_limits() {
        let root = std::env::temp_dir().join(format!(
            "astrolabe-local-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir(&root).unwrap();
        fs::create_dir(root.join("sub")).unwrap();
        fs::write(root.join("sub/item.txt"), b"test").unwrap();
        let files = LocalFiles(&root);
        assert_eq!(files.list_dir("").unwrap()[0].name, "sub");
        assert_eq!(files.list_files().unwrap(), ["sub/item.txt"]);
        assert_eq!(files.size("sub/item.txt").unwrap(), 4);
        assert_eq!(
            files.read_limited("sub/item.txt", 4).unwrap().unwrap(),
            b"test"
        );
        assert!(files.read_limited("sub/item.txt", 3).unwrap().is_none());
        assert!(files.list_dir("../").is_err());
        assert!(files.size(&root.to_string_lossy()).is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(root.parent().unwrap(), root.join("outside")).unwrap();
            assert!(files.list_dir("outside").is_err());
        }
        fs::remove_dir_all(root).unwrap();
    }
}
