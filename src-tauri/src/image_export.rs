//! Bounded PNG export for the browser-decoded image difference map.

use std::path::Path;

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine as _;

use crate::git::{GitError, GitErrorKind};

const PNG_SIGNATURE: &[u8; 8] = b"\x89PNG\r\n\x1a\n";
const MAX_IMAGE_DIMENSION: u32 = 8192;
const MAX_IMAGE_PIXELS: u64 = 4096 * 4096;
const MAX_PNG_BYTES: usize = 64 * 1024 * 1024;

fn export_error(message: impl Into<String>) -> GitError {
    let message = message.into();
    GitError {
        kind: GitErrorKind::Unknown,
        raw: Some(message.clone()),
        message,
        actions: vec![],
    }
}

fn write_png(path: String, png_base64: String, width: u32, height: u32) -> Result<(), GitError> {
    if width == 0 || height == 0 || width > MAX_IMAGE_DIMENSION || height > MAX_IMAGE_DIMENSION {
        return Err(export_error("差分マップの寸法が保存上限を超えています。"));
    }
    let pixels = u64::from(width)
        .checked_mul(u64::from(height))
        .ok_or_else(|| export_error("差分マップの画素数が不正です。"))?;
    if pixels > MAX_IMAGE_PIXELS {
        return Err(export_error(
            "差分マップは最大 4096 × 4096 画素まで保存できます。",
        ));
    }
    let max_encoded_len = MAX_PNG_BYTES.div_ceil(3) * 4;
    if png_base64.len() > max_encoded_len {
        return Err(export_error(
            "PNG データが保存上限（64 MiB）を超えています。",
        ));
    }
    let bytes = BASE64
        .decode(png_base64.as_bytes())
        .map_err(|err| export_error(format!("PNG データを読み取れませんでした: {err}")))?;
    if bytes.len() > MAX_PNG_BYTES {
        return Err(export_error(
            "PNG データが保存上限（64 MiB）を超えています。",
        ));
    }
    if bytes.len() < 24 || &bytes[..8] != PNG_SIGNATURE || &bytes[12..16] != b"IHDR" {
        return Err(export_error(
            "生成されたデータが有効な PNG ではありません。",
        ));
    }
    let png_width = u32::from_be_bytes(bytes[16..20].try_into().unwrap());
    let png_height = u32::from_be_bytes(bytes[20..24].try_into().unwrap());
    if png_width != width || png_height != height {
        return Err(export_error("PNG の寸法が差分マップと一致しません。"));
    }
    if !Path::new(&path)
        .extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| extension.eq_ignore_ascii_case("png"))
    {
        return Err(export_error("保存先の拡張子は .png にしてください。"));
    }

    std::fs::write(&path, bytes)
        .map_err(|err| export_error(format!("PNG を保存できませんでした: {err}")))
}

/// Called after the frontend has shown the native save dialog. Both decoded dimensions and
/// encoded byte size are checked again before the selected path is written.
#[tauri::command]
pub async fn save_image_diff_png(
    path: String,
    png_base64: String,
    width: u32,
    height: u32,
) -> Result<(), GitError> {
    tauri::async_runtime::spawn_blocking(move || write_png(path, png_base64, width, height))
        .await
        .map_err(|err| export_error(format!("PNG 保存タスクを完了できませんでした: {err}")))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_oversized_or_mismatched_png_metadata() {
        let tiny_png = BASE64.encode(PNG_SIGNATURE);
        assert!(write_png("map.png".into(), tiny_png, 4096, 4096).is_err());
        assert!(write_png("map.txt".into(), BASE64.encode(PNG_SIGNATURE), 1, 1).is_err());
        assert!(write_png("map.png".into(), "!".repeat(MAX_PNG_BYTES), 1, 1).is_err());
        assert!(write_png("map.png".into(), BASE64.encode(PNG_SIGNATURE), u32::MAX, 1).is_err());
    }
}
