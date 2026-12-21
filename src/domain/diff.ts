import type { CommitId } from "./types";

// 差分の対象指定。§4（差分表示）と §11（whitespace/改行）に対応。

export type DiffSource =
  /** 作業ツリーの変更。staged=true で index vs HEAD、false で worktree vs index */
  | { kind: "workdir"; staged: boolean }
  /** あるコミット vs 第1親 */
  | { kind: "commit"; id: CommitId }
  /** 2点間。from/to はブランチ名/ref も可（git diff に渡す）。
   *  mergeBase=true で 3-dot（from...to, 分岐点からの差分＝PR/ブランチレビュー相当） */
  | { kind: "range"; from: CommitId; to: CommitId; mergeBase?: boolean };

export type WhitespaceMode = "none" | "trim" | "all";

export interface DiffOptions {
  /** none=通常 / trim=行頭末無視 / all=全空白無視(git -w) */
  whitespace: WhitespaceMode;
  /** 改行(CR)差を無視（--ignore-cr-at-eol）。ゾンビ差分の切り分けにも使う */
  ignoreCrAtEol: boolean;
  contextLines: number;
}

export interface DiffSpec {
  source: DiffSource;
  /** 指定するとそのパスのみ */
  path?: string;
  options: DiffOptions;
}

export type FileDiffStatus =
  | "added"
  | "modified"
  | "deleted"
  | "renamed"
  | "copied"
  | "binary";

export interface FileDiffSummary {
  oldPath?: string;
  newPath: string;
  status: FileDiffStatus;
}

export interface FileDiff extends FileDiffSummary {
  isBinary: boolean;
/** バイナリや巨大ファイルで内容取得をスキップした場合 true（§4 非ブロッキング要件） */
  omitted: boolean;
  hunks: DiffHunk[];
}

export interface DiffHunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: DiffLine[];
}

export type DiffLineKind = "context" | "add" | "del";

export interface DiffLine {
  kind: DiffLineKind;
  content: string;
}

// ── Monaco surface 用のファイル内容取得 ──────────────────
// DiffEditor は original/modified の全文を食わせて内部で差分計算する（設計メモ §2）。

export type ContentRef =
  | { kind: "workdir" } // 作業ツリーの現物
  | { kind: "index" } // ステージ済み（stage 0）
  | { kind: "commit"; id: CommitId }
  /** マージ競合中の index ステージ（1=base, 2=ours, 3=theirs）。git show :<stage>:<path> */
  | { kind: "stage"; stage: number };

export interface FileContent {
  path: string;
  text: string;
  encoding: string;
  isBinary: boolean;
  /** 取得を諦めた巨大/バイナリ */
  omitted: boolean;
}

/** 閲覧モード（Browse / View mode）の Explorer ツリーが 1 ディレクトリを遅延展開する
 * ときの 1 エントリ。Rust domain.rs の DirEntry と対応（serde camelCase）。
 * name は直下の要素名（パス区切りを含まない）、isDir=true ならさらに展開可能。 */
export interface DirEntry {
  name: string;
  isDir: boolean;
}

// ── スプレッドシート(OOXML) 差分モデル ─────────────────────
// Rust domain.rs の SpreadsheetModel と対応（serde camelCase）。差分算出はフロント側で
// 2 ブック分（original/modified の各 ref）を突き合わせて行う。詳細は
// obsidian vault の Excel差分ビューア設計.md を参照。

export type CellKind = "number" | "string" | "bool" | "error" | "date" | "empty";

export interface CellModel {
  /** A1 形式アドレス（例 "B5"） */
  addr: string;
  /** 1-based 行 / 列 */
  row: number;
  col: number;
  /** 表示・比較用の格納値（数式セルは計算済みキャッシュ値） */
  value: string;
  /** 数式本体（先頭 "=" 抜き）。値が同じでもここが違えば「数式のみ変更」 */
  formula?: string;
  kind: CellKind;
  /** セルのメモ/コメント（legacy note または threaded comment、テキストのみ連結）。無ければ無し */
  comment?: string;
}

/** 列幅の指定（cols/col）。min/max は 1 始まりの列番号（両端含む）。width は文字幅単位 */
export interface ColWidthSpan {
  min: number;
  max: number;
  width: number;
}

/** 行高の指定（row@ht がある行のみ）。row は 1 始まり、height はポイント */
export interface RowHeightSpec {
  row: number;
  height: number;
}

/**
 * シートの寸法情報。図形/画像を Excel の生データだけからピクセル計算するために使う
 * （グリッド描画側のセル寸法は実際の Excel と一致しないので、そちらには合わせない）。
 * 変換は ui/diff/sheetGeometry.ts。
 */
export interface SheetGeometry {
  /** sheetFormatPr@defaultRowHeight（ポイント） */
  defaultRowHeight?: number;
  /** sheetFormatPr@defaultColWidth（文字幅単位） */
  defaultColWidth?: number;
  colWidths: ColWidthSpan[];
  rowHeights: RowHeightSpec[];
}

export interface SheetModel {
  name: string;
  index: number;
  /** 使用範囲 "A1:D20"（空シートは無し） */
  dimension?: string;
  /** 行高・列幅（図形の実寸計算用）。古いモデルには無いことがある */
  geometry?: SheetGeometry;
  /** 値のあるセルのみ（疎）。行→列の昇順 */
  cells: CellModel[];
}

/** 埋め込みメディア目録。バイト本体は含まない（将来 spreadsheet_part で遅延取得） */
export interface MediaEntry {
  name: string;
  size: number;
  mime: string;
}

export interface MacroModule {
  name: string;
  /** VBA モジュールのソース全文（ovba が code page 適用済みで復号したテキスト） */
  source: string;
}

export type DrawingKind = "image" | "shape";

/** xl/drawings のアンカー1件（P2）。画像(image=pic) か 図形/テキストボックス(shape=sp) か。 */
export interface DrawingAnchor {
  /** 属するシートの index（SheetModel.index に対応） */
  sheetIndex: number;
  kind: DrawingKind;
  /** 画像の zip 内メディアパーツ名（例 "xl/media/image1.png"）。spreadsheetPart の引数。図形は無し */
  mediaName?: string;
  /** 図形テキスト（xdr:sp の <a:t> 連結）。画像は無し */
  text?: string;
  /** アンカー範囲（0-based セル）。to は twoCellAnchor のときのみ */
  fromRow: number;
  fromCol: number;
  toRow?: number;
  toCol?: number;
  /** セル内のオフセット（EMU、1px = 9525EMU）。セル左上からのずれ */
  fromColOff?: number;
  fromRowOff?: number;
  toColOff?: number;
  toRowOff?: number;
  /** oneCellAnchor / absoluteAnchor の実寸（EMU）。to セルが無いアンカーの唯一の大きさ情報 */
  extCx?: number;
  extCy?: number;
}

export interface SpreadsheetModel {
  sheets: SheetModel[];
  media: MediaEntry[];
  macros: MacroModule[];
  /** 図形/画像アンカー（P2）。画像バイトは含まず spreadsheetPart で遅延取得 */
  drawings: DrawingAnchor[];
  /** OOXML として解釈できなかった（旧 .xls 等）。true のとき他は空 */
  unsupported: boolean;
}
