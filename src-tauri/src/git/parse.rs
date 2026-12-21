//! git 出力のパース処理を集約する（log / status / diff / eol / for-each-ref）。
#![allow(dead_code)]

use crate::domain::*;

// ── log ─────────────────────────────────────────────────────

/// `git log --date=raw --pretty=format:<LOG_FORMAT>` 用のフォーマット文字列。
/// レコード区切り: U+001E、フィールド区切り: U+001F（コミットメッセージに出現しない前提）。
pub const LOG_FORMAT: &str =
    "%x1e%H%x1f%P%x1f%an%x1f%ae%x1f%ad%x1f%cn%x1f%ce%x1f%cd%x1f%D%x1f%s%x1f%b";

pub fn parse_log(text: &str) -> Vec<Commit> {
    text.split('\u{1e}')
        .filter(|rec| !rec.trim().is_empty())
        .map(parse_log_record)
        .collect()
}

fn parse_log_record(rec: &str) -> Commit {
    let f: Vec<&str> = rec.split('\u{1f}').collect();
    let get = |i: usize| f.get(i).copied().unwrap_or("");

    let id = get(0).to_string();
    let parents = get(1)
        .split_whitespace()
        .map(|s| s.to_string())
        .collect::<Vec<_>>();
    let (a_ts, a_tz) = parse_raw_date(get(4));
    let (c_ts, c_tz) = parse_raw_date(get(7));
    let author = Signature {
        name: get(2).to_string(),
        email: get(3).to_string(),
        timestamp: a_ts,
        tz_offset_minutes: a_tz,
    };
    let committer = Signature {
        name: get(5).to_string(),
        email: get(6).to_string(),
        timestamp: c_ts,
        tz_offset_minutes: c_tz,
    };
    let refs = parse_refs(get(8));
    let summary = get(9).to_string();
    // body（%b）以降にフィールド区切りは出現しない前提だが、保険で残りを結合する。
    let body = if f.len() > 10 { f[10..].join("\u{1f}") } else { String::new() };
    let body = body.trim_end_matches('\n').to_string();

    Commit { id, parents, author, committer, summary, body, refs }
}

fn parse_raw_date(s: &str) -> (i64, i32) {
    let mut parts = s.split_whitespace();
    let ts = parts.next().and_then(|v| v.parse::<i64>().ok()).unwrap_or(0);
    let tz = parts.next().unwrap_or("+0000");
    (ts, parse_tz_offset(tz))
}

fn parse_tz_offset(tz: &str) -> i32 {
    if tz.len() < 5 {
        return 0;
    }
    let sign: i32 = if tz.starts_with('-') { -1 } else { 1 };
    let digits = &tz[1..];
    if digits.len() < 4 {
        return 0;
    }
    let hours: i32 = digits[0..2].parse().unwrap_or(0);
    let mins: i32 = digits[2..4].parse().unwrap_or(0);
    sign * (hours * 60 + mins)
}

fn parse_refs(s: &str) -> Vec<RefBadge> {
    let s = s.trim();
    if s.is_empty() {
        return vec![];
    }
    let mut out = vec![];
    for part in s.split(',') {
        let part = part.trim();
        if part.is_empty() {
            continue;
        }
        if let Some(rest) = part.strip_prefix("HEAD -> ") {
            out.push(RefBadge { kind: RefKind::Head, name: "HEAD".into() });
            out.push(RefBadge { kind: RefKind::LocalBranch, name: rest.to_string() });
        } else if part == "HEAD" {
            out.push(RefBadge { kind: RefKind::Head, name: "HEAD".into() });
        } else if let Some(rest) = part.strip_prefix("tag: ") {
            out.push(RefBadge { kind: RefKind::Tag, name: rest.to_string() });
        } else if part.contains('/') {
            out.push(RefBadge { kind: RefKind::RemoteBranch, name: part.to_string() });
        } else {
            out.push(RefBadge { kind: RefKind::LocalBranch, name: part.to_string() });
        }
    }
    out
}

// ── status（porcelain v2 -z）────────────────────────────────

fn decode_code(c: char) -> Option<ChangeType> {
    match c {
        'M' => Some(ChangeType::Modified),
        'A' => Some(ChangeType::Added),
        'D' => Some(ChangeType::Deleted),
        'R' => Some(ChangeType::Renamed),
        'C' => Some(ChangeType::Copied),
        'T' => Some(ChangeType::TypeChange),
        'U' => Some(ChangeType::Conflicted),
        _ => None, // '.'
    }
}

pub fn parse_status(raw: &[u8]) -> WorkingStatus {
    let text = String::from_utf8_lossy(raw).into_owned();
    let tokens: Vec<&str> = text.split('\0').filter(|s| !s.is_empty()).collect();

    let mut staged = vec![];
    let mut unstaged = vec![];
    let mut conflicted = vec![];

    let mut i = 0usize;
    while i < tokens.len() {
        let tok = tokens[i];
        if tok.starts_with('#') {
            i += 1;
            continue;
        }
        match tok.as_bytes().first() {
            Some(b'1') => {
                let parts: Vec<&str> = tok.splitn(9, ' ').collect();
                if parts.len() == 9 {
                    let xy = parts[1];
                    let path = parts[8].to_string();
                    push_ordinary(&mut staged, &mut unstaged, xy, path);
                }
                i += 1;
            }
            Some(b'2') => {
                let parts: Vec<&str> = tok.splitn(10, ' ').collect();
                if parts.len() == 10 && i + 1 < tokens.len() {
                    let xy = parts[1];
                    let xscore = parts[8];
                    let path = parts[9].to_string();
                    let orig_path = tokens[i + 1].to_string();
                    let similarity = xscore
                        .trim_start_matches(|c: char| c.is_alphabetic())
                        .parse::<u8>()
                        .ok();
                    push_rename(&mut staged, &mut unstaged, xy, path, orig_path, similarity);
                    i += 2;
                    continue;
                }
                i += 1;
            }
            Some(b'u') => {
                let parts: Vec<&str> = tok.splitn(11, ' ').collect();
                if parts.len() == 11 {
                    let path = parts[10].to_string();
                    conflicted.push(FileChange {
                        path,
                        orig_path: None,
                        staged: Some(ChangeType::Conflicted),
                        unstaged: Some(ChangeType::Conflicted),
                        similarity: None,
                        embedded_repository: false,
                    });
                }
                i += 1;
            }
            Some(b'?') => {
                let parts: Vec<&str> = tok.splitn(2, ' ').collect();
                if parts.len() == 2 {
                    unstaged.push(FileChange {
                        path: parts[1].to_string(),
                        orig_path: None,
                        staged: None,
                        unstaged: Some(ChangeType::Untracked),
                        similarity: None,
                        embedded_repository: false,
                    });
                }
                i += 1;
            }
            Some(b'!') => {
                i += 1; // --ignored は渡していないので通常出現しない
            }
            _ => {
                i += 1;
            }
        }
    }

    WorkingStatus { staged, unstaged, conflicted }
}

fn push_ordinary(staged: &mut Vec<FileChange>, unstaged: &mut Vec<FileChange>, xy: &str, path: String) {
    let chars: Vec<char> = xy.chars().collect();
    let x = chars.first().copied().unwrap_or('.');
    let y = chars.get(1).copied().unwrap_or('.');
    let s = decode_code(x);
    let u = decode_code(y);
    if s.is_some() {
        staged.push(FileChange { path: path.clone(), orig_path: None, staged: s, unstaged: u, similarity: None, embedded_repository: false });
    }
    if u.is_some() {
        unstaged.push(FileChange { path, orig_path: None, staged: s, unstaged: u, similarity: None, embedded_repository: false });
    }
}

fn push_rename(
    staged: &mut Vec<FileChange>,
    unstaged: &mut Vec<FileChange>,
    xy: &str,
    path: String,
    orig_path: String,
    similarity: Option<u8>,
) {
    let chars: Vec<char> = xy.chars().collect();
    let x = chars.first().copied().unwrap_or('.');
    let y = chars.get(1).copied().unwrap_or('.');
    let s = decode_code(x);
    let u = decode_code(y);
    if s.is_some() {
        staged.push(FileChange {
            path: path.clone(),
            orig_path: Some(orig_path.clone()),
            staged: s,
            unstaged: u,
            similarity,
            embedded_repository: false,
        });
    }
    if u.is_some() {
        unstaged.push(FileChange {
            path,
            orig_path: Some(orig_path),
            staged: s,
            unstaged: u,
            similarity,
            embedded_repository: false,
        });
    }
}

// ── diff ────────────────────────────────────────────────────

/// diff 全文が大きすぎる場合、個別ファイルの内容を省略するしきい値（バイト）。
pub const DIFF_OMIT_THRESHOLD: usize = 300_000;

pub fn parse_diff_summaries(text: &str) -> Vec<FileDiffSummary> {
    let mut fields = text.split('\0').filter(|field| !field.is_empty());
    let mut out = vec![];

    while let Some(status_field) = fields.next() {
        let (status, needs_old_path) = match status_field.as_bytes().first().copied() {
            Some(b'A') => (FileDiffStatus::Added, false),
            Some(b'M') | Some(b'T') | Some(b'U') | Some(b'X') | Some(b'B') => {
                (FileDiffStatus::Modified, false)
            }
            Some(b'D') => (FileDiffStatus::Deleted, false),
            Some(b'R') => (FileDiffStatus::Renamed, true),
            Some(b'C') => (FileDiffStatus::Copied, true),
            _ => continue,
        };
        let first_path = match fields.next() {
            Some(path) => path.to_string(),
            None => break,
        };
        let (old_path, new_path) = if needs_old_path {
            let Some(new_path) = fields.next() else {
                break;
            };
            (Some(first_path), new_path.to_string())
        } else {
            (None, first_path)
        };
        out.push(FileDiffSummary {
            old_path,
            new_path,
            status,
            is_binary: false,
            omitted: false,
            hunks: vec![],
        });
    }
    out
}

pub fn parse_diff(text: &str) -> Vec<FileDiff> {
    let lines: Vec<&str> = text.split('\n').collect();
    let mut i = 0usize;
    let mut out = vec![];

    while i < lines.len() {
        if !lines[i].starts_with("diff --git ") {
            i += 1;
            continue;
        }

        let header_line = lines[i];
        let block_start = i;
        i += 1;

        let mut old_path: Option<String> = None;
        let mut new_path = String::new();
        if let Some((a, b)) = parse_diff_git_line(header_line) {
            old_path = Some(a);
            new_path = b;
        }

        let mut status = FileDiffStatus::Modified;
        let mut is_binary = false;
        let mut saw_rename = false;
        let mut saw_copy = false;

        while i < lines.len() && !lines[i].starts_with("diff --git ") && !lines[i].starts_with("@@ ") {
            let l = lines[i];
            if let Some(p) = l.strip_prefix("--- ") {
                let p = p.trim();
                if p == "/dev/null" {
                    status = FileDiffStatus::Added;
                } else {
                    old_path = Some(strip_ab_prefix(p));
                }
            } else if let Some(p) = l.strip_prefix("+++ ") {
                let p = p.trim();
                if p == "/dev/null" {
                    status = FileDiffStatus::Deleted;
                } else {
                    new_path = strip_ab_prefix(p);
                }
            } else if l.starts_with("new file mode") {
                status = FileDiffStatus::Added;
            } else if l.starts_with("deleted file mode") {
                status = FileDiffStatus::Deleted;
            } else if let Some(p) = l.strip_prefix("rename from ") {
                saw_rename = true;
                old_path = Some(p.to_string());
            } else if let Some(p) = l.strip_prefix("rename to ") {
                saw_rename = true;
                new_path = p.to_string();
            } else if let Some(p) = l.strip_prefix("copy from ") {
                saw_copy = true;
                old_path = Some(p.to_string());
            } else if let Some(p) = l.strip_prefix("copy to ") {
                saw_copy = true;
                new_path = p.to_string();
            } else if l.starts_with("Binary files ") || l.starts_with("GIT binary patch") {
                is_binary = true;
            }
            i += 1;
        }

        if saw_rename {
            status = FileDiffStatus::Renamed;
        } else if saw_copy {
            status = FileDiffStatus::Copied;
        }

        let mut hunks = vec![];
        while i < lines.len() && lines[i].starts_with("@@ ") {
            let (old_start, old_lines, new_start, new_lines) = parse_hunk_header(lines[i]);
            i += 1;
            let mut hlines = vec![];
            while i < lines.len() {
                let l = lines[i];
                if l.starts_with("@@ ") || l.starts_with("diff --git ") {
                    break;
                }
                if l.starts_with('\\') {
                    i += 1;
                    continue; // "\ No newline at end of file"
                }
                if let Some(rest) = l.strip_prefix('+') {
                    hlines.push(DiffLine { kind: DiffLineKind::Add, content: rest.to_string() });
                } else if let Some(rest) = l.strip_prefix('-') {
                    hlines.push(DiffLine { kind: DiffLineKind::Del, content: rest.to_string() });
                } else if let Some(rest) = l.strip_prefix(' ') {
                    hlines.push(DiffLine { kind: DiffLineKind::Context, content: rest.to_string() });
                }
                // 空文字列（末尾改行由来の分割アーティファクト）は無視する。
                i += 1;
            }
            hunks.push(DiffHunk { old_start, old_lines, new_start, new_lines, lines: hlines });
        }

        let block_len: usize = lines[block_start..i].iter().map(|l| l.len() + 1).sum();
        let final_status = if is_binary { FileDiffStatus::Binary } else { status };
        let omitted = is_binary || block_len > DIFF_OMIT_THRESHOLD;
        let final_hunks = if omitted { vec![] } else { hunks };
        let final_old_path = if matches!(final_status, FileDiffStatus::Renamed | FileDiffStatus::Copied) {
            old_path
        } else {
            None
        };

        out.push(FileDiff {
            old_path: final_old_path,
            new_path,
            status: final_status,
            is_binary,
            omitted,
            hunks: final_hunks,
        });
    }

    out
}

fn parse_diff_git_line(line: &str) -> Option<(String, String)> {
    let rest = line.strip_prefix("diff --git ")?;
    let idx = rest.find(" b/")?;
    let a = &rest[..idx];
    let b = &rest[idx + 3..];
    let a = a.strip_prefix("a/").unwrap_or(a);
    Some((a.to_string(), b.to_string()))
}

fn strip_ab_prefix(p: &str) -> String {
    p.strip_prefix("a/").or_else(|| p.strip_prefix("b/")).unwrap_or(p).to_string()
}

fn parse_hunk_header(line: &str) -> (u32, u32, u32, u32) {
    let inner = line.trim_start_matches("@@ ");
    let inner = inner.split(" @@").next().unwrap_or("");
    let mut old_start = 0;
    let mut old_lines = 1;
    let mut new_start = 0;
    let mut new_lines = 1;
    for part in inner.split_whitespace() {
        if let Some(p) = part.strip_prefix('-') {
            let mut it = p.split(',');
            old_start = it.next().and_then(|v| v.parse().ok()).unwrap_or(0);
            old_lines = it.next().and_then(|v| v.parse().ok()).unwrap_or(1);
        } else if let Some(p) = part.strip_prefix('+') {
            let mut it = p.split(',');
            new_start = it.next().and_then(|v| v.parse().ok()).unwrap_or(0);
            new_lines = it.next().and_then(|v| v.parse().ok()).unwrap_or(1);
        }
    }
    (old_start, old_lines, new_start, new_lines)
}

// ── eol（`git ls-files --eol`）───────────────────────────────

pub fn parse_eol(text: &str) -> Vec<EolEntry> {
    text.lines().filter_map(parse_eol_line).collect()
}

fn parse_eol_line(line: &str) -> Option<EolEntry> {
    if line.trim().is_empty() {
        return None;
    }
    let mut tab_parts = line.splitn(2, '\t');
    let meta = tab_parts.next()?;
    let path = tab_parts.next()?.to_string();

    let mut it = meta.split_whitespace();
    let i_tok = it.next()?;
    let w_tok = it.next()?;
    let attr_tokens: Vec<&str> = it.collect();
    let attr = attr_tokens.join(" ").trim_start_matches("attr/").trim().to_string();

    let index = parse_eol_value(i_tok.trim_start_matches("i/"));
    let worktree = parse_eol_value(w_tok.trim_start_matches("w/"));
    let suspect_zombie = !eol_eq(index, worktree);

    Some(EolEntry { path, index, worktree, attr, suspect_zombie })
}

fn parse_eol_value(s: &str) -> Eol {
    match s.trim() {
        "lf" => Eol::Lf,
        "crlf" => Eol::Crlf,
        "mixed" => Eol::Mixed,
        _ => Eol::None,
    }
}

fn eol_eq(a: Eol, b: Eol) -> bool {
    matches!(
        (a, b),
        (Eol::Lf, Eol::Lf) | (Eol::Crlf, Eol::Crlf) | (Eol::Mixed, Eol::Mixed) | (Eol::None, Eol::None)
    )
}

// ── branches（`git for-each-ref`）───────────────────────────

pub const FOR_EACH_REF_FORMAT: &str =
    "%(refname)%09%(objectname)%09%(HEAD)%09%(upstream:short)%09%(upstream:track)";

pub fn parse_branches(text: &str) -> Vec<Branch> {
    text.lines().filter_map(parse_branch_line).collect()
}

fn parse_branch_line(line: &str) -> Option<Branch> {
    if line.trim().is_empty() {
        return None;
    }
    let parts: Vec<&str> = line.split('\t').collect();
    if parts.len() < 5 {
        return None;
    }
    let refname = parts[0];
    let target = parts[1].to_string();
    let is_head = parts[2].trim() == "*";
    let upstream_raw = parts[3].trim();
    let track = parts[4].trim();

    let (kind, name) = if let Some(n) = refname.strip_prefix("refs/heads/") {
        (RefKind::LocalBranch, n.to_string())
    } else if let Some(n) = refname.strip_prefix("refs/remotes/") {
        if n.ends_with("/HEAD") {
            return None; // origin/HEAD のようなシンボリック参照は除外
        }
        (RefKind::RemoteBranch, n.to_string())
    } else {
        return None;
    };

    let upstream = if upstream_raw.is_empty() { None } else { Some(upstream_raw.to_string()) };
    let (ahead, behind) = parse_track(track);

    Some(Branch { name, kind, target, is_head, upstream, ahead, behind })
}

fn parse_track(track: &str) -> (Option<u32>, Option<u32>) {
    // 例: "[ahead 2, behind 1]" / "[ahead 2]" / "[behind 1]" / "[gone]" / ""
    if track.is_empty() || track.contains("gone") {
        return (None, None);
    }
    let inner = track.trim_start_matches('[').trim_end_matches(']');
    let mut ahead = None;
    let mut behind = None;
    for part in inner.split(',') {
        let part = part.trim();
        if let Some(n) = part.strip_prefix("ahead ") {
            ahead = n.trim().parse().ok();
        } else if let Some(n) = part.strip_prefix("behind ") {
            behind = n.trim().parse().ok();
        }
    }
    (ahead, behind)
}

// ── tags（`git for-each-ref refs/tags`）─────────────────────

/// `%(refname:short)` / `%(objectname)` / `%(*objectname)` / `%(contents:subject)` を
/// NUL 区切りで並べたフォーマット。for-each-ref は `%00` を実際の NUL バイトへ展開する
/// （レコード同士は改行区切り）。
pub const TAG_FORMAT: &str =
    "%(refname:short)%00%(objectname)%00%(*objectname)%00%(contents:subject)";

pub fn parse_tags(text: &str) -> Vec<Tag> {
    text.lines().filter_map(parse_tag_line).collect()
}

fn parse_tag_line(line: &str) -> Option<Tag> {
    if line.trim().is_empty() {
        return None;
    }
    let parts: Vec<&str> = line.split('\0').collect();
    let name = parts.first().copied().unwrap_or("").to_string();
    if name.is_empty() {
        return None;
    }
    let objectname = parts.get(1).copied().unwrap_or("");
    // 注釈付きタグは %(*objectname) にデリファレンス先（コミット）が入る。
    // 軽量タグは空になるので %(objectname) をそのまま使う。
    let deref = parts.get(2).copied().unwrap_or("");
    let target = if !deref.is_empty() { deref.to_string() } else { objectname.to_string() };
    let subject = parts.get(3).copied().unwrap_or("").trim();
    let message = if subject.is_empty() { None } else { Some(subject.to_string()) };
    Some(Tag { name, target, message })
}

// ── stashes（`git stash list`）───────────────────────────────

/// `git stash list` の `--format` プレースホルダ（`%gd`/`%gs`）は `%x00` のような
/// 16進エスケープではないため、`%00` は NUL には展開されず文字列 "%00" のまま出力される。
/// レコード区切りは `-z` により実際の NUL バイトになる。
pub const STASH_FORMAT: &str = "%gd%00%gs";

pub fn parse_stashes(text: &str) -> Vec<Stash> {
    text.split('\0')
        .filter(|rec| !rec.trim().is_empty())
        .filter_map(parse_stash_record)
        .collect()
}

fn parse_stash_record(rec: &str) -> Option<Stash> {
    let mut parts = rec.splitn(2, "%00");
    let gd = parts.next()?.trim();
    let gs = parts.next().unwrap_or("").to_string();

    let index = gd
        .strip_prefix("stash@{")
        .and_then(|s| s.strip_suffix('}'))
        .and_then(|s| s.parse::<u32>().ok())?;

    let branch = parse_stash_branch(&gs);
    Some(Stash { index, message: gs, branch })
}

/// `%gs` の慣例的な書式から branch を取り出す:
/// `WIP on <branch>: <sha> <msg>` または `On <branch>: <msg>`
fn parse_stash_branch(subject: &str) -> Option<String> {
    let rest = subject.strip_prefix("WIP on ").or_else(|| subject.strip_prefix("On "))?;
    let branch = rest.split(':').next()?.trim();
    if branch.is_empty() {
        None
    } else {
        Some(branch.to_string())
    }
}

// ── tests（実際の `git` 出力を元に検証）──────────────────────

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_log_records() {
        let rec = "\u{1e}abc123\u{1f}\u{1f}Your Name\u{1f}you@example.com\u{1f}1618000000 +0900\u{1f}Your Name\u{1f}you@example.com\u{1f}1618000000 +0900\u{1f}HEAD -> master\u{1f}init\u{1f}";
        let commits = parse_log(rec);
        assert_eq!(commits.len(), 1);
        let c = &commits[0];
        assert_eq!(c.id, "abc123");
        assert!(c.parents.is_empty());
        assert_eq!(c.author.timestamp, 1618000000);
        assert_eq!(c.author.tz_offset_minutes, 9 * 60);
        assert_eq!(c.summary, "init");
        assert_eq!(c.refs.len(), 2);
        assert!(matches!(c.refs[0].kind, RefKind::Head));
        assert!(matches!(c.refs[1].kind, RefKind::LocalBranch));
    }

    #[test]
    fn parses_status_porcelain_v2() {
        // 実際に `git status --porcelain=v2 --branch -z` を実行して得た出力に基づく。
        let raw = "# branch.oid cdccc081757cbeff05109a7a1050aa987d074567\0# branch.head master\02 R. N... 100644 100644 100644 422c2b7 422c2b7 R100 crlf_renamed.txt\0crlf.txt\01 M. N... 100644 100644 100644 422c2b7 b2e9670 lf.txt\0? untracked.txt\0";
        let status = parse_status(raw.as_bytes());
        assert_eq!(status.staged.len(), 2); // rename + modify
        assert_eq!(status.unstaged.len(), 1); // untracked
        assert!(status.conflicted.is_empty());

        let renamed = status.staged.iter().find(|f| f.path == "crlf_renamed.txt").unwrap();
        assert_eq!(renamed.orig_path.as_deref(), Some("crlf.txt"));
        assert_eq!(renamed.similarity, Some(100));
        assert!(matches!(renamed.staged, Some(ChangeType::Renamed)));

        let untracked = status.unstaged.iter().find(|f| f.path == "untracked.txt").unwrap();
        assert!(matches!(untracked.unstaged, Some(ChangeType::Untracked)));
    }

    #[test]
    fn parses_diff_with_rename_and_modify() {
        let text = "diff --git a/crlf.txt b/crlf_renamed.txt\nsimilarity index 100%\nrename from crlf.txt\nrename to crlf_renamed.txt\ndiff --git a/lf.txt b/lf.txt\nindex 422c2b7..b2e9670 100644\n--- a/lf.txt\n+++ b/lf.txt\n@@ -1,2 +1,5 @@\n a\n b\n+a\n+b\n+c\n";
        let diffs = parse_diff(text);
        assert_eq!(diffs.len(), 2);
        assert!(matches!(diffs[0].status, FileDiffStatus::Renamed));
        assert_eq!(diffs[0].old_path.as_deref(), Some("crlf.txt"));
        assert_eq!(diffs[0].new_path, "crlf_renamed.txt");
        assert!(diffs[0].hunks.is_empty());

        assert!(matches!(diffs[1].status, FileDiffStatus::Modified));
        assert_eq!(diffs[1].hunks.len(), 1);
        assert_eq!(diffs[1].hunks[0].lines.len(), 5);
    }

    #[test]
    fn parses_diff_summaries_with_rename() {
        let text = "M\0src/a.rs\0R100\0src/old.rs\0src/new.rs\0D\0gone.txt\0";
        let files = parse_diff_summaries(text);
        assert_eq!(files.len(), 3);
        assert!(matches!(files[0].status, FileDiffStatus::Modified));
        assert_eq!(files[0].new_path, "src/a.rs");
        assert!(matches!(files[1].status, FileDiffStatus::Renamed));
        assert_eq!(files[1].old_path.as_deref(), Some("src/old.rs"));
        assert_eq!(files[1].new_path, "src/new.rs");
        assert!(matches!(files[2].status, FileDiffStatus::Deleted));
        assert!(files.iter().all(|file| file.hunks.is_empty()));
    }

    #[test]
    fn parses_diff_binary_and_added_deleted() {
        let text = "diff --git a/bin.dat b/bin.dat\nnew file mode 100644\nindex 0000000..afc4e8f\nBinary files /dev/null and b/bin.dat differ\ndiff --git a/lf.txt b/lf.txt\ndeleted file mode 100644\nindex 422c2b7..0000000\n--- a/lf.txt\n+++ /dev/null\n@@ -1,2 +0,0 @@\n-a\n-b\n";
        let diffs = parse_diff(text);
        assert_eq!(diffs.len(), 2);
        assert!(diffs[0].is_binary);
        assert!(diffs[0].omitted);
        assert!(matches!(diffs[0].status, FileDiffStatus::Binary));
        assert!(matches!(diffs[1].status, FileDiffStatus::Deleted));
        assert_eq!(diffs[1].hunks[0].lines.len(), 2);
    }

    #[test]
    fn parses_eol_lines() {
        let text = "i/lf    w/crlf  attr/text=auto eol=lf \tcrlf.txt\ni/lf    w/lf    attr/                 \tlf.txt\n";
        let entries = parse_eol(text);
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0].path, "crlf.txt");
        assert!(matches!(entries[0].index, Eol::Lf));
        assert!(matches!(entries[0].worktree, Eol::Crlf));
        assert_eq!(entries[0].attr, "text=auto eol=lf");
        assert!(entries[0].suspect_zombie);
        assert!(!entries[1].suspect_zombie);
    }

    #[test]
    fn parses_branch_lines() {
        let text = "refs/heads/master\tcdccc081757cbeff05109a7a1050aa987d074567\t*\t\t\nrefs/remotes/origin/HEAD\tdeadbeef\t\t\t\nrefs/remotes/origin/master\tdeadbeef\t\torigin/master\t[behind 1]\n";
        let branches = parse_branches(text);
        assert_eq!(branches.len(), 2); // origin/HEAD は除外される
        let local = branches.iter().find(|b| b.name == "master" && matches!(b.kind, RefKind::LocalBranch)).unwrap();
        assert!(local.is_head);
        let remote = branches.iter().find(|b| matches!(b.kind, RefKind::RemoteBranch)).unwrap();
        assert_eq!(remote.name, "origin/master");
        assert_eq!(remote.behind, Some(1));
    }

    #[test]
    fn parses_tags_annotated_and_lightweight() {
        // 実際に `git for-each-ref --format='%(refname:short)%00%(objectname)%00%(*objectname)%00%(contents:subject)' refs/tags`
        // を実行して得た出力に基づく（注釈付き v1.0.0 + 軽量 v1.0.1-lw）。
        let text = "v1.0.0\u{0}fc94893cd81df173ad37544e4b974850e0f41e79\u{0}c01364d95135d83a159fea79055ea62b3cd907dd\u{0}First release\nv1.0.1-lw\u{0}8a09e20677aa1d95a99e6970ae49d631b4e8240e\u{0}\u{0}ver2 test\n";
        let tags = parse_tags(text);
        assert_eq!(tags.len(), 2);

        let annotated = tags.iter().find(|t| t.name == "v1.0.0").unwrap();
        // 注釈付きタグ: target はデリファレンス先のコミット（*objectname）。
        assert_eq!(annotated.target, "c01364d95135d83a159fea79055ea62b3cd907dd");
        assert_eq!(annotated.message.as_deref(), Some("First release"));

        let lightweight = tags.iter().find(|t| t.name == "v1.0.1-lw").unwrap();
        // 軽量タグ: *objectname が空なので objectname（コミット自体）を使う。
        assert_eq!(lightweight.target, "8a09e20677aa1d95a99e6970ae49d631b4e8240e");
        assert_eq!(lightweight.message.as_deref(), Some("ver2 test"));
    }

    #[test]
    fn parses_empty_tags() {
        assert!(parse_tags("").is_empty());
    }

    #[test]
    fn parses_stashes_with_and_without_wip() {
        // 実際に `git stash list -z --format='%gd%00%gs'` を実行して得た出力に基づく。
        // `%00` は for-each-ref と異なり NUL には展開されず、リテラル文字列のまま残る。
        // レコード区切り（-z）のみが実際の NUL バイトになる。
        let text = "stash@{0}%00WIP on QqpP: 8a09e20 ver2 test\u{0}stash@{1}%00On QqpP: my custom stash message\u{0}";
        let stashes = parse_stashes(text);
        assert_eq!(stashes.len(), 2);

        let wip = stashes.iter().find(|s| s.index == 0).unwrap();
        assert_eq!(wip.message, "WIP on QqpP: 8a09e20 ver2 test");
        assert_eq!(wip.branch.as_deref(), Some("QqpP"));

        let on = stashes.iter().find(|s| s.index == 1).unwrap();
        assert_eq!(on.message, "On QqpP: my custom stash message");
        assert_eq!(on.branch.as_deref(), Some("QqpP"));
    }

    #[test]
    fn parses_empty_stashes() {
        assert!(parse_stashes("").is_empty());
    }
}
