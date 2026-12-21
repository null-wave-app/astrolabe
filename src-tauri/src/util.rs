//! 共通ヘルパの置き場（横断的な純粋関数）。git 出力パース等の共有ロジックはここへ。
#![allow(dead_code)]

use crate::domain::CommitId;

/// 表示用の短縮 hash。長さは仮定しない（SHA-256 は 64 文字）。
pub fn short_id(id: &CommitId, len: usize) -> String {
    id.chars().take(len).collect()
}
