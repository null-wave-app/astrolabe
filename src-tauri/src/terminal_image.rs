use std::fs::OpenOptions;
use std::io::Write;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::ipc::{InvokeBody, Request};

static NEXT_IMAGE: AtomicU64 = AtomicU64::new(0);

// A path pasted into a CLI must remain readable across terminal hide/show and repo switches.
#[derive(Default)]
pub struct PastedImages(Mutex<Vec<PathBuf>>);

impl PastedImages {
    pub fn clear(&self) {
        for path in self.0.lock().unwrap_or_else(|e| e.into_inner()).drain(..) {
            let _ = std::fs::remove_file(path);
        }
    }
}

#[tauri::command]
pub async fn terminal_save_image(
    request: Request<'_>,
    images: tauri::State<'_, PastedImages>,
) -> Result<String, String> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("画像データを読み取れませんでした。".into());
    };
    if bytes.len() > 32 * 1024 * 1024 || !bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Err("貼り付けには 32 MiB 以下の PNG 画像を使用してください。".into());
    }
    let time = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let serial = NEXT_IMAGE.fetch_add(1, Ordering::Relaxed);
    let path = std::env::temp_dir().join(format!(
        "astrolabe-paste-{}-{time}-{serial}.png",
        std::process::id()
    ));
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options
        .open(&path)
        .map_err(|e| format!("一時画像を作成できませんでした: {e}"))?;
    let result = file.write_all(bytes);
    drop(file);
    if let Err(e) = result {
        let _ = std::fs::remove_file(&path);
        return Err(format!("画像を保存できませんでした: {e}"));
    }
    let name = path.to_string_lossy().into_owned();
    images
        .0
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .push(path);
    Ok(name)
}
