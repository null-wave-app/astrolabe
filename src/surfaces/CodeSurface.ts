import type { FileContent } from "../domain/diff";

// 差分/編集の表示面（設計メモ §2）。能力ベースで薄く切る。
// 当面の実装は Monaco だけ（MonacoDiffSurface が Diffable, Viewable を実装）。
// CodeMirror 乗り換えや Mergeable はこの seam の裏で後から差し替える（YAGNI）。

export interface CodeSurface {
  mount(el: HTMLElement): void;
  dispose(): void;
}

export interface Viewable extends CodeSurface {
  showFile(file: FileContent, opts?: { readOnly?: boolean }): void;
}

export interface Diffable extends CodeSurface {
  showDiff(
    original: FileContent,
    modified: FileContent,
    opts?: {
      /** modified 側を編集可能に（設計メモ §2: 差分を見ながらその場編集）*/
      editableModified?: boolean;
      /** Monaco ignoreTrimWhitespace（§4 whitespace 無視クイック）*/
      ignoreTrimWhitespace?: boolean;
    },
  ): void;
  /** editableModified 時のみ */
  onModifiedChange?(cb: (text: string) => void): void;
}

// ── 後回し（コンフリクト解決フェーズで実装。§8）──
export interface Mergeable extends CodeSurface {
  showConflict(
    base: FileContent,
    ours: FileContent,
    theirs: FileContent,
  ): void;
  getResolved(): string;
}
