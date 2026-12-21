// ドメイン型（フロント・バック共通の語彙）。
// ⚠️ src-tauri/src/domain.rs と対応。Rust 側は #[serde(rename_all = "camelCase")] で
//    ここのフィールド名に一致させること。将来 tauri-specta で自動生成に置換したい（TODO）。

/** コミットの完全 hash */
export type CommitId = string;

export interface Signature {
  name: string;
  email: string;
  /** Unix epoch 秒 */
  timestamp: number;
  /** UTC からのオフセット分 */
  tzOffsetMinutes: number;
}

export interface Commit {
  id: CommitId;
  /** 親。マージは2つ以上。ルートは空 */
  parents: CommitId[];
  author: Signature;
  committer: Signature;
  /** 1行目（subject） */
  summary: string;
  /** subject 以降の本文 */
  body: string;
  /** このコミットを指す ref（branch/tag/HEAD）。log 取得時に付与 */
  refs: RefBadge[];
}

export type RefKind = "localBranch" | "remoteBranch" | "tag" | "head";

export interface RefBadge {
  kind: RefKind;
  /** 表示名（例: "main", "origin/main", "v1.0.0"） */
  name: string;
}

export interface Branch {
  name: string;
  kind: Extract<RefKind, "localBranch" | "remoteBranch">;
  target: CommitId;
  isHead: boolean;
  /** ローカルブランチの upstream（例 "origin/main"） */
  upstream?: string;
  /** upstream に対する ahead/behind */
  ahead?: number;
  behind?: number;
}

export interface RepoInfo {
  path: string;
  /** 現在の HEAD ブランチ名。detached の場合 undefined */
  head?: string;
  detached: boolean;
}

// ── status ──────────────────────────────────────────────

/** git status porcelain v2 の変化種別 */
export type ChangeType =
  | "added"
  | "modified"
  | "deleted"
  | "renamed"
  | "copied"
  | "typeChange"
  | "untracked"
  | "ignored"
  | "conflicted";

export interface FileChange {
  path: string;
  /** rename/copy 時の元パス */
  origPath?: string;
  /** index（ステージ済み）側の状態 */
  staged?: ChangeType;
  /** working tree（未ステージ）側の状態 */
  unstaged?: ChangeType;
  /** 名前変更の類似度 0-100 */
  similarity?: number;
  /** 親リポジトリの submodule として未登録の入れ子 Git リポジトリ。 */
  embeddedRepository?: boolean;
}

export interface WorkingStatus {
  staged: FileChange[];
  unstaged: FileChange[];
  /** コンフリクト中のファイル */
  conflicted: FileChange[];
}

/** index 上のステージ済みファイル内容のサイズ（削除は含まない）。 */
export interface StagedFileSize {
  path: string;
  size: number;
}

/** マージ競合中の2つの側の名前。ours/theirs を実名で出すため（§7 コンフリクト解決）。 */
export interface ConflictSides {
  /** 現在のブランチ側（HEAD、例 "main"）。detached なら "HEAD" 等 */
  ours: string;
  /** 取り込もうとしている側（MERGE_HEAD 由来のブランチ/stash 名。不明なら "相手" 等） */
  theirs: string;
}

/** git config のスコープ別ファイル（設定モーダルの生テキスト編集用、#2）。scope=local|global|system */
export type ConfigScope = "local" | "global" | "system";
export interface ConfigFile {
  scope: ConfigScope;
  /** 解決した設定ファイルの絶対パス（表示用） */
  path: string;
  content: string;
  /** 書き込み可能か（system は false になりがち→UI は読み取り専用に） */
  writable: boolean;
}

/** git config の有効値ビュー1行（#2）。キー | system | global | local | 有効(勝ち) */
export interface ConfigEntry {
  key: string;
  system?: string;
  global?: string;
  local?: string;
  /** 最終的に効いている値 */
  effectiveValue: string;
  /** それがどの scope 由来か */
  effectiveScope: ConfigScope;
}

// ── 改行コード（§11 ゾンビ差分検出）──────────────────────

export type Eol = "lf" | "crlf" | "mixed" | "none";

/** `git ls-files --eol` 由来 */
export interface EolEntry {
  path: string;
  index: Eol; // i/
  worktree: Eol; // w/
  attr: string; // attr/ （例 "text=auto", "" など）
  /** index と worktree が食い違う = ゾンビ差分の疑い */
  suspectZombie: boolean;
}

// ── タグ / スタッシュ（§6, §7）──────────────────────────

export interface Tag {
  name: string;
  target: CommitId;
  /** annotated tag のメッセージ（lightweight tag は無し） */
  message?: string;
}

export interface Stash {
  /** stash@{index} の index */
  index: number;
  message: string;
  /** stash を作った時のブランチ */
  branch?: string;
}

// ── worktree 一覧（linked worktrees、§6）──────────────────

/** `git worktree list --porcelain` の 1 エントリ。先頭がメイン worktree。
 *  サイドバー Worktrees セクションで一覧表示し、クリックでその path を開く。 */
export interface WorktreeEntry {
  /** worktree の絶対パス */
  path: string;
  /** チェックアウト中のコミット sha（bare は無し） */
  head?: string;
  /** チェックアウト中のブランチ短縮名（detached/bare は無し） */
  branch?: string;
  /** bare リポジトリの worktree か */
  isBare: boolean;
  /** detached HEAD 状態か */
  isDetached: boolean;
  /** ロックされているか */
  isLocked: boolean;
  /** 現在開いているリポジトリ自身のエントリか */
  isCurrent: boolean;
}

// ── リモート（§6, §10 リポジトリ設定）──────────────────────

export interface Remote {
  name: string;
  /** fetch URL */
  url: string;
  /** push URL（fetch と異なる場合のみ） */
  pushUrl?: string;
}

// ── fan-out 逆マージ（§6）──────────────────────────────

// ── 外部 diff/textconv ドライバ検出（§17 UX）──────────────
// git config に残る diff.<name>.command / diff.<name>.textconv のうち、
// 実行ファイルが見つからないもの（例: git-xl 部分アンインストール後の残骸）。

export interface BrokenDiffDriver {
  /** 設定キー（例 "diff.xl.command"） */
  key: string;
  /** 設定値から取り出したプログラム部分（例 "git-xl-diff.exe"） */
  program: string;
}

// ── SSH 鍵一覧（§10）──────────────────────────────────

export interface SshKey {
  /** ファイル名の stem（例 id_ed25519） */
  name: string;
  /** .pub のフルパス */
  path: string;
  /** 鍵種別（ed25519 / rsa / ...） */
  type?: string;
  /** 公開鍵の1行 */
  publicKey: string;
  /** フィンガープリント（SHA256:...） */
  fingerprint?: string;
  /** 対応する秘密鍵ファイルが存在するか */
  hasPrivate: boolean;
}

export type MergeOutcome = "upToDate" | "fastForward" | "clean" | "conflict";

export interface MergePreview {
  branch: string;
  outcome: MergeOutcome;
  /** conflict 時の衝突ファイル */
  conflictFiles?: string[];
}

export type FanoutOutcome = "upToDate" | "fastForward" | "merged" | "conflict" | "error";

export interface FanoutResult {
  branch: string;
  outcome: FanoutOutcome;
  pushed?: boolean;
  message?: string;
}

export interface BranchPushResult {
  branch: string;
  remote: string;
  success: boolean;
  message?: string;
}

// ── リポジトリ全体のファイル内容検索（Ctrl+Shift+F）─────────────

export interface GrepQuery {
  /** 検索文字列。regex=false なら固定文字列として扱う（メタ文字のエスケープ不要）。 */
  pattern: string;
  /** 正規表現（拡張 POSIX）として解釈するか。 */
  regex: boolean;
  /** 大文字小文字を区別するか。 */
  caseSensitive: boolean;
  /** 未追跡ファイルも対象にするか（.gitignore は常に尊重される）。 */
  includeUntracked: boolean;
  /**
   * 対象パスの絞り込み。空白/カンマ区切りで複数指定でき、いずれかに当たれば対象（OR）。
   * ワイルドカードを含まない語は部分一致として扱われる（`.ts` や `ui` がそのまま使える）。
   */
  pathFilter?: string;
  /** 除外するパス。書式は pathFilter と同じ。除外だけの指定も可。 */
  pathExclude?: string;
}

export interface GrepMatch {
  /** リポジトリルートからの相対パス。 */
  path: string;
  /** 1 始まりの行番号。 */
  line: number;
  /** ヒット行の内容（長さキャップ済み）。 */
  text: string;
}

export interface GrepResult {
  matches: GrepMatch[];
  /** 上限で打ち切られたか（UI で「先頭 N 件のみ」と示すため）。 */
  truncated: boolean;
}

// ── 操作ログ（§12 監査ログ。ディスク永続 JSONL）──────────────

export interface CommandLogEntry {
  /** `ui` は利用者が開始した操作、`git` はアプリ内部の Git コマンド。 */
  kind?: "ui" | "git" | "session" | string;
  /** 明示的なユーザー操作から実行された Git コマンドか。 */
  userInitiated?: boolean;
  /** Unix epoch ミリ秒 */
  timestamp: number;
  /** 実行対象リポジトリ（clone/init 等は無し） */
  repo?: string;
  /** 実行した git 引数（URL 内トークンはマスク済み） */
  args: string[];
  success: boolean;
  exitCode?: number;
  durationMs: number;
  /** stderr（長さキャップ済み） */
  stderr?: string;
}
