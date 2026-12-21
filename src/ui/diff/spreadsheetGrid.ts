import type { SheetModel } from "../../domain/diff";
import type { AlignedRow } from "./spreadsheetDiff";

/**
 * 疎な SheetModel.cells から密な 2 次元グリッドを組み立て、TSV にシリアライズする。
 * P0 の「テキストモード」用: 既存の Monaco diff サーフェスへそのまま流し込める形にする。
 * 数式セルも P0 では formula ではなく value（計算済みキャッシュ値）を出力する
 * （formula の表示は後続フェーズ）。
 *
 * - シート未指定 / セル無し → ""。
 * - 行・列の広がりは cells の実際の row/col の最大値から決める（dimension は使わない。
 *   dimension はヒントに過ぎず、実データと食い違う可能性があるため）。
 * - セルが無い箇所は空文字列で埋める。
 */
export function sheetToTsv(sheet: SheetModel | undefined): string {
  if (!sheet || sheet.cells.length === 0) return "";

  let maxRow = 0;
  let maxCol = 0;
  for (const cell of sheet.cells) {
    if (cell.row > maxRow) maxRow = cell.row;
    if (cell.col > maxCol) maxCol = cell.col;
  }
  if (maxRow <= 0 || maxCol <= 0) return "";

  const grid: string[][] = Array.from({ length: maxRow }, () => Array(maxCol).fill(""));
  for (const cell of sheet.cells) {
    grid[cell.row - 1][cell.col - 1] = cell.value;
  }

  return grid.map((row) => row.join("\t")).join("\n");
}

/**
 * 1 行（アライン済み AlignedRow）が検索クエリに一致するか判定する純関数（行フィルタ用）。
 * 差分ビュー・閲覧ビュー双方の SpreadsheetGridView が同じ判定で行を絞り込むために共有する。
 *
 * - 大文字小文字を無視した部分一致（substring）。
 * - クエリが空（トリム後 ""）なら常に true = 全行表示（＝フィルタ無効・従来挙動）。
 * - 各セルの旧値・新値のいずれかにクエリが含まれれば一致（どの列でヒットしても可）。
 * - 行見出し（表示行番号）も対象に含める。「123」のような数値で行番号ジャンプ的に使える。
 *   ※ 列アドレス（"B" 等の列名）はほぼ全行にヒットしノイズが大きいので対象にしない。
 *
 * 会社のスプレッドシート値を扱うため、この関数は判定にのみ用い、値をログ出力してはならない。
 */
export function rowMatchesQuery(row: AlignedRow, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (q === "") return true;
  // 行見出し（matched/added=newRow, removed=oldRow）。数値検索でのジャンプ用。
  const displayRow = row.newRow ?? row.oldRow;
  if (displayRow != null && String(displayRow).includes(q)) return true;
  for (const cell of row.cells) {
    if ((cell.oldValue ?? "").toLowerCase().includes(q)) return true;
    if ((cell.newValue ?? "").toLowerCase().includes(q)) return true;
  }
  return false;
}
