//! ドメイン型。フロントの src/domain/*.ts と対応する。
//! serde は camelCase 出力で TS のフィールド名に一致させる。
//! （将来 tauri-specta で TS を自動生成に置換したい。TODO）
#![allow(dead_code)]

use serde::{Deserialize, Serialize};

pub type CommitId = String;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Signature {
    pub name: String,
    pub email: String,
    pub timestamp: i64,
    pub tz_offset_minutes: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Commit {
    pub id: CommitId,
    pub parents: Vec<CommitId>,
    pub author: Signature,
    pub committer: Signature,
    pub summary: String,
    pub body: String,
    pub refs: Vec<RefBadge>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RefKind {
    LocalBranch,
    RemoteBranch,
    Tag,
    Head,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RefBadge {
    pub kind: RefKind,
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Branch {
    pub name: String,
    pub kind: RefKind, // LocalBranch | RemoteBranch
    pub target: CommitId,
    pub is_head: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub upstream: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ahead: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub behind: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoInfo {
    pub path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub head: Option<String>,
    pub detached: bool,
}

// ── status ──────────────────────────────────────────────

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ChangeType {
    Added,
    Modified,
    Deleted,
    Renamed,
    Copied,
    TypeChange,
    Untracked,
    Ignored,
    Conflicted,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileChange {
    pub path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub orig_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub staged: Option<ChangeType>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unstaged: Option<ChangeType>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub similarity: Option<u8>,
    /// 親リポジトリの submodule として登録されていない、入れ子の Git リポジトリ。
    /// 通常ファイルとして stage すると意図せず gitlink になるため UI で明示して操作を抑止する。
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub embedded_repository: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkingStatus {
    pub staged: Vec<FileChange>,
    pub unstaged: Vec<FileChange>,
    pub conflicted: Vec<FileChange>,
}

/// index 上のステージ済み blob のサイズ。削除済みファイルは含めない。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StagedFileSize {
    pub path: String,
    pub size: u64,
}

/// マージ競合中の2つの側の名前（ours/theirs を実名で出すため）。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConflictSides {
    pub ours: String,
    pub theirs: String,
}

/// git config のスコープ別ファイル（設定モーダルの生テキスト編集用、#2）。
/// scope = "local" | "global" | "system"。存在しないファイルは content="" で返す。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigFile {
    pub scope: String,
    /// 解決した設定ファイルの絶対パス（表示用。解決できなければ空）。
    pub path: String,
    pub content: String,
    /// 書き込み可能か（system は権限が無いことが多い→false で UI が読み取り専用にする）。
    pub writable: bool,
}

/// git config の有効値ビュー1行（#2）。キーごとに scope 別の値と「最終的に効く値」を出す。
/// `git config --list --show-origin --show-scope` を集約して作る。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigEntry {
    pub key: String,
    /// 各 scope の値（未設定は None）。同一 scope 内で多値なら最後を採用（git の実効と一致）。
    pub system: Option<String>,
    pub global: Option<String>,
    pub local: Option<String>,
    /// 最終的に効いている値と、それがどの scope 由来か（"system"|"global"|"local"）。
    pub effective_value: String,
    pub effective_scope: String,
}

// ── 改行コード（§11）──────────────────────────────────────

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Eol {
    Lf,
    Crlf,
    Mixed,
    None,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EolEntry {
    pub path: String,
    pub index: Eol,
    pub worktree: Eol,
    pub attr: String,
    pub suspect_zombie: bool,
}

// ── 差分（src/domain/diff.ts と対応）─────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum DiffSource {
    Workdir { staged: bool },
    Commit { id: CommitId },
    Range {
        from: CommitId,
        to: CommitId,
        /// 3-dot（from...to, 分岐点からの差分＝ブランチレビュー相当）
        #[serde(default)]
        merge_base: bool,
    },
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum WhitespaceMode {
    None,
    Trim,
    All,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffOptions {
    pub whitespace: WhitespaceMode,
    pub ignore_cr_at_eol: bool,
    pub context_lines: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffSpec {
    pub source: DiffSource,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    pub options: DiffOptions,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FileDiffStatus {
    Added,
    Modified,
    Deleted,
    Renamed,
    Copied,
    Binary,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileDiffSummary {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub old_path: Option<String>,
    pub new_path: String,
    pub status: FileDiffStatus,
    pub is_binary: bool,
    pub omitted: bool,
    pub hunks: Vec<DiffHunk>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileDiff {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub old_path: Option<String>,
    pub new_path: String,
    pub status: FileDiffStatus,
    pub is_binary: bool,
    pub omitted: bool,
    pub hunks: Vec<DiffHunk>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffHunk {
    pub old_start: u32,
    pub old_lines: u32,
    pub new_start: u32,
    pub new_lines: u32,
    pub lines: Vec<DiffLine>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DiffLineKind {
    Context,
    Add,
    Del,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffLine {
    pub kind: DiffLineKind,
    pub content: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ContentRef {
    Workdir,
    Index,
    Commit { id: CommitId },
    /// マージ競合中の index ステージ（1=base, 2=ours, 3=theirs）。git show :<stage>:<path>
    Stage { stage: u8 },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileContent {
    pub path: String,
    pub text: String,
    pub encoding: String,
    pub is_binary: bool,
    pub omitted: bool,
}

/// 閲覧モード（Browse / View mode）の Explorer ツリーが 1 ディレクトリを
/// 遅延展開するときの 1 エントリ。`browse_list_dir` が返す。
/// name はそのディレクトリ直下の要素名（パス区切りを含まない）、is_dir=true なら
/// さらに展開可能なサブディレクトリ。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DirEntry {
    pub name: String,
    pub is_dir: bool,
}

// ── スプレッドシート(OOXML) 差分モデル（Excel差分ビューア設計.md）──────
// .xlsx/.xlsm を「path,ref ごとに1ブック分」の正規化モデルにして返す。
// 差分の算出（セル/行/列アライン）はフロント側で 2 ブック分を突き合わせて行う。
// バイト本体を含む重いパーツ（画像等）はここには乗せず、将来 spreadsheet_part で遅延取得する。
// P0 では sheets のみ実装。media/macros は後段（P2/P4）で埋める前提の器。

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpreadsheetModel {
    /// ワークシート（ブック内の並び順どおり）。
    pub sheets: Vec<SheetModel>,
    /// 埋め込みメディア（画像等）の目録。バイト本体は含まない（遅延取得, P2）。
    pub media: Vec<MediaEntry>,
    /// VBA マクロモジュール（P4）。
    pub macros: Vec<MacroModule>,
    /// 図形/画像アンカー（P2）。xl/drawings の pic/sp を、属するシートとアンカーセルつきで列挙。
    /// 画像バイトは含まない（遅延取得は spreadsheet_part）。
    pub drawings: Vec<DrawingAnchor>,
    /// OOXML として解釈できなかった（旧 .xls 等 / 破損）。true のとき他フィールドは空。
    pub unsupported: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SheetModel {
    pub name: String,
    pub index: u32,
    /// 使用範囲 "A1:D20"（空シートは None）。
    pub dimension: Option<String>,
    /// 行高・列幅（図形/画像を Excel の生データからピクセル計算するために使う）。
    #[serde(default)]
    pub geometry: SheetGeometry,
    /// 値のあるセルのみ（疎）。行→列の昇順で列挙する。
    pub cells: Vec<CellModel>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CellModel {
    /// A1 形式アドレス（例 "B5"）。
    pub addr: String,
    /// 1-based 行 / 列。
    pub row: u32,
    pub col: u32,
    /// 表示・比較用の格納値（数値も文字列化）。数式セルは計算済みキャッシュ値。
    pub value: String,
    /// 数式本体（先頭 "=" は含めない）。無ければ None。値が同じでもここが違えば「数式のみ変更」。
    pub formula: Option<String>,
    pub kind: CellKind,
    /// セルのメモ/コメント（legacy note または threaded comment、テキストのみ連結）。無ければ None。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub comment: Option<String>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CellKind {
    Number,
    String,
    Bool,
    Error,
    Date,
    Empty,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaEntry {
    /// zip 内パーツ名（例 "xl/media/image1.png"）。将来 spreadsheet_part の引数に渡す。
    pub name: String,
    pub size: u64,
    pub mime: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MacroModule {
    pub name: String,
    /// VBA モジュールのソース全文（ovba が code page 適用済みで復号したテキスト）。
    /// 差分はフロントで old/new を Monaco テキスト差分に流す。
    pub source: String,
}

/// 列幅の指定（`cols/col`）。`min`/`max` は 1 始まりの列番号（両端含む）。
/// `width` は Excel の「標準フォントの最大数字幅を 1 とした文字幅」単位。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ColWidthSpan {
    pub min: u32,
    pub max: u32,
    pub width: f64,
}

/// 行高の指定（`row@ht` を持つ行のみ）。`row` は 1 始まり、`height` はポイント。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RowHeightSpec {
    pub row: u32,
    pub height: f64,
}

/// シートの寸法情報。図形/画像を**Excel の生データだけ**からピクセル計算するために使う。
///
/// グリッド描画側のセル寸法（固定行高・可変列幅）とは無関係に、Excel が持っている
/// 行高・列幅だけで自己完結した座標を出す。ビューア側のセル寸法は実際の Excel と
/// 一致していないため、そちらに合わせても正しくならない。
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SheetGeometry {
    /// `sheetFormatPr@defaultRowHeight`（ポイント）。無ければフロント側の既定 15pt。
    pub default_row_height: Option<f64>,
    /// `sheetFormatPr@defaultColWidth`（文字幅単位）。無ければフロント側の既定 8.43。
    pub default_col_width: Option<f64>,
    pub col_widths: Vec<ColWidthSpan>,
    pub row_heights: Vec<RowHeightSpec>,
}

/// xl/drawings のアンカー1件（P2）。画像(pic) か 図形/テキストボックス(sp) か。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DrawingAnchor {
    /// 属するシートの index（SheetModel.index に対応）。
    pub sheet_index: u32,
    pub kind: DrawingKind,
    /// 画像の場合の zip 内メディアパーツ名（例 "xl/media/image1.png"）。spreadsheet_part の引数。
    /// 図形(テキストボックス)の場合は None。
    pub media_name: Option<String>,
    /// 図形テキスト（xdr:sp の <a:t> 連結）。画像の場合は None。
    pub text: Option<String>,
    /// アンカー範囲（0-based セル）。to は twoCellAnchor のときのみ。
    pub from_row: u32,
    pub from_col: u32,
    pub to_row: Option<u32>,
    pub to_col: Option<u32>,
    /// セル内のオフセット（EMU、1px = 9525EMU）。セルの左上からのずれ。
    /// これが無いとセルの途中に置かれた図形の位置・大きさが合わない。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from_col_off: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from_row_off: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub to_col_off: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub to_row_off: Option<i64>,
    /// oneCellAnchor / absoluteAnchor の実寸（EMU）。`xdr:ext@cx/cy`。
    /// to セルを持たないアンカーはこれが唯一の大きさの情報源。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ext_cx: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ext_cy: Option<i64>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DrawingKind {
    Image,
    Shape,
}

// ── タグ / スタッシュ（§6, §7）──────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Tag {
    pub name: String,
    pub target: CommitId,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Stash {
    pub index: u32,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
}

// ── リモート（§6, §10）──────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Remote {
    pub name: String,
    pub url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub push_url: Option<String>,
}

// ── worktree 一覧（linked worktrees、§6）──────────────────
// `git worktree list --porcelain` の 1 レコードを表す。先頭レコードがメイン worktree。
// サイドバーの Worktrees セクションで一覧表示し、クリックでその path を開くのに使う。

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeEntry {
    /// worktree の絶対パス。
    pub path: String,
    /// チェックアウト中のコミット sha（bare worktree は無し）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub head: Option<String>,
    /// チェックアウト中のブランチ短縮名（refs/heads/ を除いたもの。detached/bare は無し）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
    /// bare リポジトリの worktree か。
    pub is_bare: bool,
    /// detached HEAD 状態か。
    pub is_detached: bool,
    /// ロックされているか（`locked` 行の有無）。
    pub is_locked: bool,
    /// この worktree が現在開いているリポジトリ（照会先パス）自身か。
    pub is_current: bool,
}

// ── 外部 diff/textconv ドライバ検出（§17 UX）──────────────
// git config に残る diff.<name>.command / diff.<name>.textconv のうち、
// 実行ファイルが見つからないもの（例: git-xl 部分アンインストール後の残骸）。
// アプリ自体は diff を --no-ext-diff で描画するため影響は受けないが、
// コマンドラインの `git diff` は壊れたままになるためユーザーへ通知する。

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrokenDiffDriver {
    /// 設定キー（例 "diff.xl.command"）
    pub key: String,
    /// 設定値から取り出したプログラム部分（例 "git-xl-diff.exe"）
    pub program: String,
}

// ── SSH 鍵一覧（§10）──────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SshKey {
    pub name: String,
    pub path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub r#type: Option<String>,
    pub public_key: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fingerprint: Option<String>,
    pub has_private: bool,
}

// ── fan-out 逆マージ（§6）──────────────────────────────

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum MergeOutcome {
    UpToDate,
    FastForward,
    Clean,
    Conflict,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MergePreview {
    pub branch: String,
    pub outcome: MergeOutcome,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub conflict_files: Option<Vec<String>>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FanoutOutcome {
    UpToDate,
    FastForward,
    Merged,
    Conflict,
    Error,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FanoutResult {
    pub branch: String,
    pub outcome: FanoutOutcome,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pushed: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

/// 複数ブランチ push のブランチごとの結果。失敗しても残りのブランチは継続する。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BranchPushResult {
    pub branch: String,
    pub remote: String,
    pub success: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

// ── リポジトリ全体のファイル内容検索（Ctrl+Shift+F）─────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GrepQuery {
    /// 検索文字列。`regex=false` なら固定文字列として扱う。
    pub pattern: String,
    /// 正規表現として解釈するか（false なら固定文字列＝メタ文字をエスケープ不要）。
    #[serde(default)]
    pub regex: bool,
    /// 大文字小文字を区別するか（既定 false＝区別しない）。
    #[serde(default)]
    pub case_sensitive: bool,
    /// 未追跡ファイルも検索対象にするか（既定 true。まだコミットしていない新規ファイルも拾う）。
    #[serde(default)]
    pub include_untracked: bool,
    /// 対象パスの絞り込み。空白/カンマ区切りで複数指定でき、いずれかに当たれば対象（OR）。
    /// ワイルドカードを含まない語は部分一致として扱う（`.ts` や `ui` がそのまま使える）。
    #[serde(default)]
    pub path_filter: Option<String>,
    /// 除外するパス。書式は `path_filter` と同じで、当たったものを対象から外す。
    #[serde(default)]
    pub path_exclude: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GrepMatch {
    /// リポジトリルートからの相対パス。
    pub path: String,
    /// 1 始まりの行番号。
    pub line: u32,
    /// その行の内容（長さキャップ済み）。
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GrepResult {
    pub matches: Vec<GrepMatch>,
    /// 上限で打ち切ったか（UI で「先頭 N 件のみ」と出すため）。
    pub truncated: bool,
}

// ── 操作ログ（§12 監査ログ。ディスク永続 JSONL）──────────────

/// 既存のログ行には `kind` が無いため、読み込み時の既定値は `"git"`。
fn default_log_kind() -> String {
    "git".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommandLogEntry {
    /// レコード種別。`"git"`=git 子プロセス実行、`"ui"`=画面操作の足跡、
    /// `"session"`=起動/終了マーカー。
    ///
    /// webview がクラッシュすると（Windows の `STATUS_BREAKPOINT` 等）JS 側に溜めた
    /// 情報は全て失われるため、「直前に何をしていたか」は同じ JSONL へ即時 append して
    /// 残すしかない。git 実行と画面操作を1本の時系列に混ぜるのは意図的で、
    /// クラッシュ前の手順を追うには順序が揃っているほうが役に立つ。
    #[serde(default = "default_log_kind")]
    pub kind: String,
    /// 利用者が明示的に開始した Git 操作か。未指定の旧ログは false。
    #[serde(default)]
    pub user_initiated: bool,
    /// Unix epoch ミリ秒
    pub timestamp: i64,
    /// 実行対象リポジトリ（clone/init 等 cwd 実行は無し）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub repo: Option<String>,
    /// 実行した git 引数（URL 内の認証情報はマスク済み）
    pub args: Vec<String>,
    pub success: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exit_code: Option<i32>,
    pub duration_ms: u64,
    /// stderr（長さキャップ済み。空なら None）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stderr: Option<String>,
}
