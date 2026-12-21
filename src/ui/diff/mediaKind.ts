/** 拡張子から「画像 / 動画 / 音声 / それ以外」を判定する純関数。Monaco 非依存でテスト可能。 */
export type MediaKind = "image" | "video" | "audio";

const IMAGE_EXTS = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "bmp",
  "svg",
  "ico",
  "avif",
]);

const VIDEO_EXTS = new Set(["mp4", "webm", "mov", "m4v", "ogv"]);

/** webview の <audio> でそのまま再生できるもの。バックエンドの mime_for_ext と対応させる。 */
const AUDIO_EXTS = new Set(["wav", "mp3", "ogg", "oga", "m4a", "aac", "flac", "opus"]);

/**
 * パスの拡張子から画像/動画/音声を判定する。該当しなければ null（＝テキスト扱いで Monaco）。
 * クエリ文字列やフラグメントは考慮しない（ローカルパス前提）。大文字小文字は無視。
 */
export function mediaKind(path: string | null | undefined): MediaKind | null {
  if (!path) return null;
  const dot = path.lastIndexOf(".");
  if (dot < 0 || dot === path.length - 1) return null;
  const ext = path.slice(dot + 1).toLowerCase();
  if (IMAGE_EXTS.has(ext)) return "image";
  if (VIDEO_EXTS.has(ext)) return "video";
  if (AUDIO_EXTS.has(ext)) return "audio";
  return null;
}
