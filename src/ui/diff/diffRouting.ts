import type { ComponentType } from "react";

import { mediaKind } from "./mediaKind";
import { isDelimitedText, isSpreadsheet } from "./spreadsheetKind";
import type { DiffTarget } from "./diffTarget";

/** 拡張子から「差分ペインがどのビューアへ振り分けるか」を表す判定結果。 */
export type DiffRouteKind = "spreadsheet" | "psd" | "media" | "markdown" | "html" | "text";

/**
 * MarkdownDiffView / HtmlPreviewView の [Text] タブが埋め込む「生テキスト差分サーフェス」の型。
 * 既定（メイン差分ペイン = DiffSurfaceView 経由）は TextDiffSurfaceView（HunkStagingPanel 込み、
 * 作業ツリー向け）。BranchDiffSurface（コミット間/ブランチ間の差分）はこれを HunkStagingPanel
 * を含まない MonacoBranchDiffSurface に差し替えて渡す（HunkStagingPanel をコミット間差分に
 * 出すとステージング UI が誤って出てしまうため。BranchDiffSurface.tsx 冒頭のコメント参照）。
 */
export type DiffTextSurfaceComponent = ComponentType<{ target: DiffTarget | null }>;

function extOf(path: string | null | undefined): string | null {
  if (!path) return null;
  const dot = path.lastIndexOf(".");
  if (dot < 0 || dot === path.length - 1) return null;
  return path.slice(dot + 1).toLowerCase();
}

/** .md / .markdown か（大文字小文字無視）。 */
export function isMarkdownPath(path: string | null | undefined): boolean {
  const ext = extOf(path);
  return ext === "md" || ext === "markdown";
}

/** .html / .htm か（大文字小文字無視）。 */
export function isHtmlPath(path: string | null | undefined): boolean {
  const ext = extOf(path);
  return ext === "html" || ext === "htm";
}

/**
 * 差分ペインのルーティング判定を一箇所に集約した純関数（Monaco 非依存・テスト可能）。
 *
 * DiffSurfaceView（メイン差分ペイン）と BranchDiffSurface（ブランチ差分/ファイル履歴の
 * 差分ペイン）が、この 1 関数を共有して使う。以前は両者が別々に拡張子判定ロジックを
 * 持っていて、BranchDiffSurface 側は isSpreadsheet しか見ておらず、画像/動画/Markdown/HTML
 * を素通しで Monaco に渡していた。Monaco はテキストとして読めない内容を isBinary 判定して
 * 「バイナリファイルのため表示できません」を出すため、対応拡張子のはずのファイルが
 * ブランチ差分/履歴でだけ「バイナリ」に見える drift が生まれていた。判定を 1 関数に
 * まとめることで、今後どちらかだけが対応漏れになることを構造的に防ぐ。
 *
 * 優先順位: スプレッドシート(.xlsx/.xlsm)・区切りテキスト(.csv/.tsv) > 画像/動画 > Markdown >
 * HTML > それ以外(テキスト/Monaco)。csv/tsv は xlsx と同じ "spreadsheet" ルートに載せるが、
 * モデル取得経路だけが違う（バックエンド OOXML ではなく本文テキストをフロントでパース）。
 * その分岐は SpreadsheetDiffView 側が拡張子から delimiterForPath で決める。
 */
export function routeDiffPath(path: string | null | undefined): DiffRouteKind {
  if (isSpreadsheet(path) || isDelimitedText(path)) return "spreadsheet";
  if (extOf(path) === "psd") return "psd";
  if (mediaKind(path)) return "media";
  if (isMarkdownPath(path)) return "markdown";
  if (isHtmlPath(path)) return "html";
  return "text";
}
