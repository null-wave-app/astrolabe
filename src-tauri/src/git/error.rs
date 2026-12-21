//! エラー翻訳層（§17）。生の git stderr を `raw` に隠し、`kind`/`message`/`actions` を
//! フロント向けに組み立てる。ここに検出パターンを集約する。
#![allow(dead_code)]

use super::{GitAction, GitError, GitErrorKind};

/// git 実行に失敗した際、stdout/stderr の文言から `GitError` を組み立てる。
/// `args` はコマンド固有の翻訳（例: 同じ stderr でも `stash`/`switch`/`merge` で
/// 文言を出し分ける）に使う。
pub fn translate(args: &[&str], stdout: &str, stderr: &str) -> GitError {
    let raw_source = if stderr.trim().is_empty() {
        stdout.to_string()
    } else {
        stderr.to_string()
    };
    let haystack = format!("{stdout}\n{stderr}");
    let lower = haystack.to_lowercase();

    // stale index.lock（別の git プロセス、またはクラッシュした前回操作の残骸）。
    // 汎用の未コミット/その他ブランチより先に判定して勝たせる。
    if haystack.contains("index.lock")
        && (haystack.contains("File exists") || haystack.contains("Another git process"))
    {
        return GitError {
            kind: GitErrorKind::IndexLockExists,
            message: "別の Git プロセスが動作中か、前回の操作が異常終了して、ロックファイル (.git/index.lock) が残っています。他に Git を使っている操作がないことを確認してから、ロックを削除して再試行してください。".into(),
            raw: Some(raw_source),
            actions: vec![GitAction {
                id: "removeIndexLock".into(),
                label: "ロックを削除して再試行".into(),
                danger: Some(true),
            }],
        };
    }

    if lower.contains("not a git repository") || lower.contains("cannot change to") {
        return GitError {
            kind: GitErrorKind::NotARepository,
            message: "選択したフォルダは Git リポジトリではありません。".into(),
            raw: Some(raw_source),
            actions: vec![],
        };
    }

    // `not fully merged` はブランチ削除以外の出力にも現れ得るため、Git の
    // コマンド引数も確認する。UI がこの kind を受けたときだけ、明示確認後に
    // 同じブランチへ -D を再試行する。
    let is_safe_branch_delete = args.first().copied() == Some("branch")
        && args.iter().any(|arg| *arg == "-d")
        && !args.iter().any(|arg| *arg == "-D" || *arg == "--force");
    if is_safe_branch_delete && lower.contains("not fully merged") {
        return GitError {
            kind: GitErrorKind::BranchNotFullyMerged,
            message: "このブランチは現在の履歴に完全にはマージされていません。削除するとコミットが失われる可能性があります。".into(),
            raw: Some(raw_source),
            actions: vec![],
        };
    }

    // マージ進行中でのブランチ切替不可。UI 側で kind を見て「中止して切替 / 続ける」
    // ダイアログを出すため、ここでは actions を付けない。
    if lower.contains("cannot switch branch while merging")
        || lower.contains("you need to resolve your current index first")
    {
        return GitError {
            kind: GitErrorKind::MergeInProgress,
            message: "マージが完了していません。切り替える前にマージを中止（リセット）するか、現在のブランチでマージを続けてください。".into(),
            raw: Some(raw_source),
            actions: vec![],
        };
    }

    if haystack.contains("Your local changes")
        || haystack.contains("would be overwritten")
        || haystack.contains("Please commit your changes or stash them")
        || haystack.contains("Please move or remove them before you switch branches")
    {
        // 同じ stderr パターンでも、どの操作で起きたかによって適切な文言が変わる
        // （例: stash apply の衝突を「ブランチ切替」の文言で出すのは誤り）。
        let op = args.first().copied().unwrap_or("");
        if op == "stash" {
            return GitError {
                kind: GitErrorKind::UncommittedChangesBlockSwitch,
                message: "作業ツリーの変更と競合するため、スタッシュを適用できません。先に変更をコミット/退避してください。".into(),
                raw: Some(raw_source),
                actions: vec![],
            };
        }

        if op == "switch" || op == "checkout" {
            return GitError {
                kind: GitErrorKind::UncommittedChangesBlockSwitch,
                message: "未コミットの変更があるため、ブランチを切り替えられません。".into(),
                raw: Some(raw_source),
                actions: vec![
                    GitAction {
                        id: "stashAndSwitch".into(),
                        label: "変更を退避して切り替え".into(),
                        danger: None,
                    },
                    GitAction {
                        id: "keepAndSwitch".into(),
                        label: "変更を保持したまま切り替え".into(),
                        danger: None,
                    },
                    GitAction {
                        id: "discardAndSwitch".into(),
                        label: "変更を破棄して切り替え".into(),
                        danger: Some(true),
                    },
                ],
            };
        }

        // merge/pull やその他の操作: ブランチ切替固有の文言・アクションを出さない
        // 中立な文言にフォールバックする。
        return GitError {
            kind: GitErrorKind::UncommittedChangesBlockSwitch,
            message: "作業ツリーの変更と競合するため、この操作を完了できませんでした。".into(),
            raw: Some(raw_source),
            actions: vec![],
        };
    }

    if lower.contains("nothing to commit") {
        return GitError {
            kind: GitErrorKind::NothingToCommit,
            message: "コミットする変更がありません。".into(),
            raw: Some(raw_source),
            actions: vec![],
        };
    }

    if haystack.contains("CONFLICT (")
        || haystack.contains("Automatic merge failed")
        || haystack.contains("fix conflicts and then commit")
    {
        return GitError {
            kind: GitErrorKind::MergeConflict,
            message: "マージ競合が発生しました。競合を解決してください。".into(),
            raw: Some(raw_source),
            actions: vec![],
        };
    }

    if lower.contains("host key verification failed")
        || lower.contains("authenticity of host")
        || lower.contains("no matching host key")
        || lower.contains("permanently added")
        || lower.contains("known_hosts")
    {
        // 可能なら stderr からホスト名を抜き出し、フロントが `add_known_host(host)` を
        // 呼べるよう action id に埋め込む（`addKnownHost:<host>` 形式。抽出できない
        // 場合は host 無しの `addKnownHost` にフォールバックし、汎用メッセージにする）。
        let host = extract_host(&raw_source);
        let (message, action_id) = match &host {
            Some(h) => (format!("リモートホスト '{h}' の鍵を確認できませんでした。"), format!("addKnownHost:{h}")),
            None => ("リモートホストの鍵を確認できませんでした。".to_string(), "addKnownHost".to_string()),
        };
        return GitError {
            kind: GitErrorKind::HostKeyUnknown,
            message,
            raw: Some(raw_source),
            actions: vec![GitAction {
                id: action_id,
                label: "known_hosts に追加して再試行".into(),
                danger: None,
            }],
        };
    }

    if lower.contains("authentication failed")
        || lower.contains("could not read username")
        || lower.contains("could not read password")
        || lower.contains("permission denied (publickey)")
        || lower.contains("invalid username or password")
        || lower.contains("terminal prompts disabled")
    {
        return GitError {
            kind: GitErrorKind::AuthRequired,
            message: "認証が必要です。認証情報を確認してください。".into(),
            raw: Some(raw_source),
            actions: vec![],
        };
    }

    // 追跡先（upstream）未設定で pull/push できない。fetch 自体は成功して
    // "From <remote> ..." が stderr の先頭に混ざるため、生のままだと「成功したのに英語で
    // 怒られている」ように見える。git 自身のヒント行から現在ブランチ名を拾って案内する。
    // 「has no upstream branch」は `The current branch <name> has no upstream branch.` の
    // ようにブランチ名が文中に挟まるため、固定文ではなく部分一致で拾う。
    if lower.contains("no tracking information for the current branch")
        || lower.contains("has no upstream branch")
    {
        let branch = extract_upstream_hint_branch(&raw_source);
        let cmd = match branch.as_deref() {
            Some(b) => format!("git branch --set-upstream-to=origin/{b} {b}"),
            None => "git branch --set-upstream-to=origin/<ブランチ名>".to_string(),
        };
        let name = branch.as_deref().unwrap_or("このブランチ");
        return GitError {
            kind: GitErrorKind::NoUpstream,
            message: format!(
                "{name} には追跡先（upstream）が設定されていないため、pull するリモートとブランチが決まりません。\
                 Push すると追跡先が自動設定されるので、まず Push するのが手軽です。\
                 追跡先だけ先に決めたい場合は `{cmd}`（リモート名が origin 以外ならそこを差し替え）。"
            ),
            raw: Some(raw_source),
            actions: vec![],
        };
    }

    if lower.contains("could not resolve host")
        || lower.contains("failed to connect")
        || lower.contains("connection timed out")
        || lower.contains("network is unreachable")
        || lower.contains("unable to access")
        || lower.contains("could not read from remote repository")
    {
        return GitError {
            kind: GitErrorKind::NetworkError,
            message: "ネットワークに接続できませんでした。".into(),
            raw: Some(raw_source),
            actions: vec![],
        };
    }

    // 外部 diff ドライバ（git config diff.*.command）が壊れている/削除残骸。
    // アプリ自体は diff を全呼び出しに --no-ext-diff を付けて自前パースするため
    // ここには到達しないはずだが、ユーザーが端末で生の git を叩いた場合に備えたフォールバック。
    if lower.contains("external diff died")
        || (lower.contains("cannot spawn") && lower.contains("diff"))
    {
        return GitError {
            kind: GitErrorKind::Unknown,
            message: "外部 diff ドライバの設定（git config diff.*.command）が壊れています。git-xl 等の削除残骸かもしれません。`git config --unset` で該当設定を外すと直ります。".into(),
            raw: Some(raw_source),
            actions: vec![],
        };
    }

    // コマンドライン長の上限超過（Windows は約 32KB）。「ファイル名が長すぎます」と
    // 同じ "filename too long" 文言で出るが、原因も対処もまったく別物なので
    // MAX_PATH の案内（core.longpaths / レジストリ）より先に判定する。
    // これを取り違えると、パスの長さは無関係なのにレジストリを触らせてしまう。
    //
    // 典型例: 大量ファイルを選んで stash。`git stash push` は pathspec を内部で
    // git サブコマンドに引数として渡し直すため、`--pathspec-from-file` で標準入力から
    // 渡してもこの上限には当たる（git 2.36 / Windows では 600 件程度で頭打ち）。
    // 初回コミットがまだ無いリポジトリでの stash。git stash は HEAD を必要とするため
    // 何もできない。生文言（"You do not have the initial commit yet"）は原因が伝わらない。
    if lower.contains("do not have the initial commit") {
        return GitError {
            kind: GitErrorKind::Unknown,
            message: "このリポジトリにはまだ1つもコミットが無いため、スタッシュできません（stash は HEAD を基準に退避するため）。\
                 先に最初のコミットを作ってください。".into(),
            raw: Some(raw_source),
            actions: vec![],
        };
    }

    if lower.contains("cannot spawn git") && lower.contains("too long") {
        return GitError {
            kind: GitErrorKind::Unknown,
            message: "対象ファイルが多すぎて、git に渡すコマンドラインが Windows の上限（約32KB）を超えました。\
                 ファイルを選んで実行する代わりに「全部」を選ぶと、ファイル一覧を渡さずに済むので件数に関係なく実行できます。\
                 一部だけ処理したい場合は、選ぶ件数を数百件程度まで減らしてください。\
                 （パスの長さの問題ではないので core.longpaths の設定は関係ありません）".into(),
            raw: Some(raw_source),
            actions: vec![],
        };
    }

    // Windows の MAX_PATH 超過（os error 206）。長いパス名/深い階層のリポジトリで
    // checkout/clone/clean 等が失敗する。core.longpaths で回避できることがあるため案内する。
    if lower.contains("os error 206")
        || haystack.contains("ファイル名または拡張子が長すぎます")
        || lower.contains("filename too long")
    {
        return GitError {
            kind: GitErrorKind::Unknown,
            message: "パスが Windows の上限（260文字）を超えています。次の2つを両方行うと回避できます: \
                (1) git 側 `git config --global core.longpaths true`（clone はリポジトリ作成前なので --global が必須。system に false があると負けるので `git config --system --get core.longpaths` も確認）／\
                (2) OS 側 管理者 PowerShell で LongPathsEnabled を有効化（`Set-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\FileSystem' LongPathsEnabled 1` → 再起動）。古い git では core.longpaths だけでは実ファイル作成時に 206 が出るため OS 側の長パス有効化も必要です。".into(),
            raw: Some(raw_source),
            actions: vec![],
        };
    }

    if lower.contains("detached head") {
        return GitError {
            kind: GitErrorKind::DetachedHead,
            message: "detached HEAD 状態です。".into(),
            raw: Some(raw_source),
            actions: vec![],
        };
    }

    // 未分類のエラーは生の git 出力をそのままメッセージに出す（エンジニアに見せられるよう
    // 隠さない）。長大なバナーを避けるため先頭 ~600 文字にキャップするが、raw には全文を残す。
    let trimmed = raw_source.trim();
    let message = if trimmed.is_empty() {
        "Git コマンドの実行に失敗しました。".to_string()
    } else if trimmed.chars().count() > 600 {
        trimmed.chars().take(600).collect()
    } else {
        trimmed.to_string()
    };
    GitError {
        kind: GitErrorKind::Unknown,
        message,
        raw: Some(raw_source),
        actions: vec![],
    }
}

/// stderr から `authenticity of host 'HOST (IP)'` 形式のホスト名を抜き出す。
/// 見つからなければ None（呼び出し側は汎用メッセージにフォールバックする）。
fn extract_host(text: &str) -> Option<String> {
    let idx = text.find("host '")?;
    let rest = &text[idx + "host '".len()..];
    let end = rest.find(['\'', ' '])?;
    let host = &rest[..end];
    if host.is_empty() {
        None
    } else {
        Some(host.to_string())
    }
}

/// upstream 未設定エラーの中で git 自身が出すヒント行
/// `git branch --set-upstream-to=origin/<branch> <current-branch>` から、
/// 末尾の「現在のブランチ名」を抜き出す。`<branch>` はプレースホルダなので採らない。
/// 見つからなければ None（呼び出し側は汎用文言にフォールバックする）。
fn extract_upstream_hint_branch(text: &str) -> Option<String> {
    let idx = text.find("--set-upstream-to=")?;
    let rest = &text[idx..];
    // ヒント行の残りを空白区切りで見て、`--set-upstream-to=...` の次のトークンを取る。
    let mut it = rest.split_whitespace();
    let _flag = it.next()?;
    let branch = it.next()?.trim();
    // プレースホルダ（`<branch>` 等）や空文字は採用しない。
    if branch.is_empty() || branch.starts_with('<') {
        return None;
    }
    Some(branch.to_string())
}

/// std::io エラー（git バイナリが見つからない等）を GitError に変換する。
pub fn io_error(e: std::io::Error) -> GitError {
    let raw = e.to_string();
    let path_too_long = e.raw_os_error() == Some(206)
        || raw.contains("ファイル名または拡張子が長すぎます")
        || raw.to_lowercase().contains("filename or extension is too long")
        || raw.to_lowercase().contains("os error 206");
    let has_path_report = raw.contains("対象パス（全");
    let git_missing = e.kind() == std::io::ErrorKind::NotFound;
    GitError {
        kind: GitErrorKind::Unknown,
        message: if path_too_long && has_path_report {
            "Windows の上限を超える長さのコマンドラインまたはパスを Git に渡しました。git の未インストールではありません。［対象パスを表示］から、Gitへ渡したパスを全件確認できます。".into()
        } else if path_too_long {
            "Windows の上限を超える長さのパスを処理できませんでした。git の未インストールではありません。詳細にOSエラーを表示します。".into()
        } else if git_missing {
            "Git が見つかりません。Git for Windows をインストールし、アプリを再起動してください。".into()
        } else {
            "git コマンドを実行できませんでした。git がインストールされているか確認してください。".into()
        },
        raw: Some(raw),
        actions: if git_missing { vec![GitAction { id: "installGit".into(), label: "Git for Windows を入手".into(), danger: None }] } else { vec![] },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_error_206_is_not_reported_as_missing_git() {
        let err = io_error(std::io::Error::from_raw_os_error(206));
        assert!(err.message.contains("Windows"));
        assert!(err.message.contains("未インストールではありません"));
    }

    const OVERWRITTEN_STDERR: &str = "error: Your local changes to the following files would be overwritten by merge:\n\tfoo.txt\nPlease commit your changes or stash them before you merge.";

    #[test]
    fn stash_apply_conflict_yields_stash_wording_not_switch_wording() {
        let err = translate(&["stash", "apply", "stash@{0}"], "", OVERWRITTEN_STDERR);
        assert!(matches!(err.kind, GitErrorKind::UncommittedChangesBlockSwitch));
        assert!(err.message.contains("スタッシュ"));
        assert!(!err.message.contains("ブランチを切り替え"));
        // switch 専用のアクション（stashAndSwitch 等）が紛れ込んでいないこと。
        assert!(err.actions.is_empty());
    }

    #[test]
    fn switch_conflict_keeps_existing_switch_wording_and_actions() {
        let err = translate(&["switch", "feature"], "", OVERWRITTEN_STDERR);
        assert!(matches!(err.kind, GitErrorKind::UncommittedChangesBlockSwitch));
        assert!(err.message.contains("ブランチを切り替え"));
        let ids: Vec<&str> = err.actions.iter().map(|a| a.id.as_str()).collect();
        assert_eq!(ids, vec!["stashAndSwitch", "keepAndSwitch", "discardAndSwitch"]);
    }

    #[test]
    fn checkout_conflict_also_keeps_switch_wording() {
        let err = translate(&["checkout", "somebranch"], "", OVERWRITTEN_STDERR);
        assert!(err.message.contains("ブランチを切り替え"));
    }

    #[test]
    fn merge_conflict_from_local_changes_uses_neutral_wording() {
        let err = translate(&["merge"], "", OVERWRITTEN_STDERR);
        assert!(matches!(err.kind, GitErrorKind::UncommittedChangesBlockSwitch));
        assert!(!err.message.contains("スタッシュ"));
        assert!(!err.message.contains("ブランチを切り替え"));
        assert!(err.actions.is_empty());
    }

    #[test]
    fn switch_while_merging_yields_merge_in_progress_kind_without_actions() {
        let stderr = "fatal: cannot switch branch while merging\nConsider \"git merge --quit\" or \"git worktree add\".";
        let err = translate(&["switch", "feature"], "", stderr);
        assert!(matches!(err.kind, GitErrorKind::MergeInProgress));
        assert!(err.actions.is_empty());
    }

    #[test]
    fn checkout_with_unresolved_index_is_merge_in_progress() {
        let stderr = "error: you need to resolve your current index first";
        let err = translate(&["checkout", "main"], "", stderr);
        assert!(matches!(err.kind, GitErrorKind::MergeInProgress));
    }

    #[test]
    fn only_safe_branch_delete_gets_not_fully_merged_kind() {
        let stderr = "error: the branch 'feature' is not fully merged.\nhint: If you are sure...";
        let err = translate(&["branch", "-d", "feature"], "", stderr);
        assert!(matches!(err.kind, GitErrorKind::BranchNotFullyMerged));
        assert!(err.message.contains("完全にはマージされていません"));
    }

    #[test]
    fn force_branch_delete_does_not_get_retry_confirmation_kind() {
        let stderr = "error: the branch 'feature' is not fully merged.";
        let err = translate(&["branch", "-D", "feature"], "", stderr);
        assert!(matches!(err.kind, GitErrorKind::Unknown));
    }

    #[test]
    fn unrelated_not_fully_merged_output_does_not_get_branch_delete_kind() {
        let stderr = "not fully merged";
        let err = translate(&["merge", "feature"], "", stderr);
        assert!(matches!(err.kind, GitErrorKind::Unknown));
    }

    #[test]
    fn broken_external_diff_driver_yields_helpful_guidance() {
        let stderr = "error: cannot spawn git-xl-diff.exe: No such file or directory\nfatal: external diff died, stopping at foo.txt";
        let err = translate(&["diff"], "", stderr);
        assert!(err.message.contains("外部 diff ドライバ"));
        assert!(err.message.contains("git config --unset"));
    }

    /// Simulated pull failure with successful fetch output before the tracking error.
    const NO_TRACKING_STDERR: &str = "From git.example.com:team/demo\n   1111111..2222222  master     -> origin/master\nThere is no tracking information for the current branch.\nPlease specify which branch you want to merge with.\nSee git-pull(1) for details.\n\n    git pull <remote> <branch>\n\nIf you wish to set tracking information for this branch you can do so with:\n\n    git branch --set-upstream-to=origin/<branch> feature/demo/sample\n";

    #[test]
    fn missing_upstream_is_translated_to_japanese_with_branch_name() {
        let err = translate(&["pull"], "", NO_TRACKING_STDERR);
        assert!(matches!(err.kind, GitErrorKind::NoUpstream));
        // 英語の生文言をそのまま出さない。
        assert!(!err.message.contains("There is no tracking information"));
        // git のヒント行末尾から現在ブランチ名を拾えている（`<branch>` を拾っていない）。
        assert!(err.message.contains("feature/demo/sample"));
        assert!(!err.message.contains("<branch>"));
        // 生の出力は raw に残す（隠さない方針）。
        assert!(err.raw.as_deref().unwrap().contains("There is no tracking information"));
    }

    #[test]
    fn push_without_upstream_is_also_no_upstream() {
        let stderr = "fatal: The current branch feature/x has no upstream branch.";
        let err = translate(&["push"], "", stderr);
        assert!(matches!(err.kind, GitErrorKind::NoUpstream));
    }

    #[test]
    fn upstream_hint_branch_ignores_placeholder() {
        // ヒント行が無い場合とプレースホルダのみの場合は None にフォールバックする。
        assert_eq!(extract_upstream_hint_branch("no hint here"), None);
        assert_eq!(
            extract_upstream_hint_branch("git branch --set-upstream-to=origin/<branch> <branch>"),
            None
        );
        assert_eq!(
            extract_upstream_hint_branch("git branch --set-upstream-to=origin/main main"),
            Some("main".to_string())
        );
    }

    #[test]
    fn windows_long_path_os_error_yields_longpaths_guidance() {
        let stderr = "error: unable to create file some/very/long/path (Filename too long)\nfatal: unable to checkout working tree\nwarning: Clone succeeded, but checkout failed.\n(os error 206)";
        let err = translate(&["checkout"], "", stderr);
        assert!(matches!(err.kind, GitErrorKind::Unknown));
        assert!(err.message.contains("core.longpaths"));
    }

    #[test]
    fn windows_long_path_japanese_message_yields_longpaths_guidance() {
        let stderr = "指定されたパスが見つかりません。(ファイル名または拡張子が長すぎます。)";
        let err = translate(&["clean"], "", stderr);
        assert!(err.message.contains("core.longpaths"));
    }
}
