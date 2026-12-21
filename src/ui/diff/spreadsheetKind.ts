/** 拡張子から「スプレッドシート(OOXML)」かどうかを判定する純関数。mediaKind.ts と同じ形。 */
const SPREADSHEET_EXTS = new Set(["xlsx", "xlsm"]);

/** 区切りテキスト（フロントでパースしてグリッドに載せる csv/tsv）の拡張子。 */
const DELIMITED_EXTS = new Set(["csv", "tsv"]);

function extOf(path: string | null | undefined): string | null {
  if (!path) return null;
  const dot = path.lastIndexOf(".");
  if (dot < 0 || dot === path.length - 1) return null;
  return path.slice(dot + 1).toLowerCase();
}

/**
 * パスの拡張子が .xlsx / .xlsm なら true。該当しなければ false（＝通常のテキスト差分）。
 * クエリ文字列やフラグメントは考慮しない（ローカルパス前提）。大文字小文字は無視。
 */
export function isSpreadsheet(path: string | null | undefined): boolean {
  const ext = extOf(path);
  return ext != null && SPREADSHEET_EXTS.has(ext);
}

/**
 * パスの拡張子が .csv / .tsv なら true。OOXML と違い、これらはプレーンテキストなので
 * バックエンド（workspace.spreadsheetModel）を呼ばず、本文テキストをフロントでパースして
 * 同じグリッドビューアに載せる（delimitedText.ts）。isSpreadsheet とは別述語にしておくことで、
 * 「グリッド表示するがモデル取得経路は別」という差を呼び出し側で取り違えないようにする。
 */
export function isDelimitedText(path: string | null | undefined): boolean {
  const ext = extOf(path);
  return ext != null && DELIMITED_EXTS.has(ext);
}
