import type { CellModel, SpreadsheetModel } from "../../domain/diff";
import { colNumToLetter } from "./spreadsheetDiff";

/**
 * CSV / TSV（区切りテキスト）をフロント側でパースして、既存のスプレッドシートグリッド
 * ビューア（SpreadsheetGridView）が描画・差分できる SpreadsheetModel に変換する純モジュール。
 *
 * OOXML(.xlsx/.xlsm) と違って csv/tsv はプレーンテキストなので、バックエンドの
 * workspace.spreadsheetModel は呼ばない。DiffSurfaceView の useFileContentOrEmpty で
 * 取得した本文テキストを parseDelimited → delimitedToSpreadsheetModel の順に通して
 * 単一シートのモデルを作り、既存の行 LCS アライン + セル差分にそのまま乗せる。
 */

/** csv=カンマ / tsv=タブ。拡張子から区切り文字を決める（SpreadsheetDiffView が使う）。 */
export type Delimiter = "," | "\t";

/**
 * 拡張子から区切り文字を返す。.csv→"," / .tsv→"\t"。それ以外（区切りテキストでない）は null。
 * クエリ/フラグメントは考慮しない（ローカルパス前提）。大文字小文字は無視。
 */
export function delimiterForPath(path: string | null | undefined): Delimiter | null {
  if (!path) return null;
  const dot = path.lastIndexOf(".");
  if (dot < 0 || dot === path.length - 1) return null;
  const ext = path.slice(dot + 1).toLowerCase();
  if (ext === "csv") return ",";
  if (ext === "tsv") return "\t";
  return null;
}

/**
 * 区切りテキストを 2 次元配列（行 → セル）にパースする純関数。
 *
 * CSV（delimiter=","）は RFC 4180 準拠:
 * - フィールドは `"` で囲める。囲まれたフィールドは区切り文字・CR/LF・エスケープされた
 *   引用符（`""` → `"`）を含められる。
 * - 引用符はフィールド先頭でのみ「囲み開始」として解釈する（途中の `"` はリテラル）。
 * - 囲まれていないフィールドはそのまま（verbatim）取り込む。
 *
 * TSV（delimiter="\t"）は慣例的にフィールドを引用符で囲まないため、タブを常にハード区切りと
 * 見なし、`"` はリテラルとして保持する（CRLF は同様に処理）。
 *
 * 行終端は `\r\n` / `\r` / `\n` のいずれも 1 行区切りとして扱う。末尾に改行が 1 つだけある
 * 場合はそれで最終行を終端するだけで、余分な空行は生成しない。一方、明示的な空行
 * （例 "a\n\n" の 2 行目）は空フィールド 1 個の行として保持する。
 */
export function parseDelimited(text: string, delimiter: Delimiter): string[][] {
  // 引用符処理を行うのは CSV のみ（TSV では `"` はただの文字）。
  const quoting = delimiter === ",";

  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  const n = text.length;
  let i = 0;
  while (i < n) {
    const ch = text[i];

    if (inQuotes) {
      if (ch === '"') {
        // `""` はエスケープされた引用符 1 個。単独の `"` は囲みの終了。
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i += 1;
        continue;
      }
      // 囲み内は改行も区切り文字もリテラルとして取り込む。
      field += ch;
      i += 1;
      continue;
    }

    // フィールド先頭の `"` だけが囲みの開始（途中の `"` はリテラル扱い）。
    if (quoting && ch === '"' && field === "") {
      inQuotes = true;
      i += 1;
      continue;
    }
    if (ch === delimiter) {
      row.push(field);
      field = "";
      i += 1;
      continue;
    }
    if (ch === "\r") {
      // CRLF は 1 区切り、単独 CR も 1 区切り。
      row.push(field);
      field = "";
      rows.push(row);
      row = [];
      i += text[i + 1] === "\n" ? 2 : 1;
      continue;
    }
    if (ch === "\n") {
      row.push(field);
      field = "";
      rows.push(row);
      row = [];
      i += 1;
      continue;
    }

    field += ch;
    i += 1;
  }

  // ループ終了時に未確定のフィールド/行が残っていれば最終行として確定する
  // （＝末尾に改行が無いファイルの最後の行）。逆に末尾が改行で終わっていれば
  // 行は終端時に push 済みなので、ここでは何もせず余分な空行を作らない。
  if (inQuotes || field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  return rows;
}

/**
 * parseDelimited の結果（行 → セル文字列）から単一シートの SpreadsheetModel を組み立てる。
 *
 * - シートは 1 枚のみ（name は呼び出し側がファイル名などから決める）。両側（旧/新）で同じ
 *   name を使うことで、SpreadsheetDiffView のシートタブ union が 1 タブに揃う。
 * - ギャップのある行（列数がバラバラ）は最大列数へパディングして矩形化する。短い行の
 *   足りない列は空文字セルで埋めるので、グリッドは常に矩形になり、行 LCS も列位置で
 *   素直に突き合う。
 * - すべてテキストなので kind は空なら "empty" / それ以外は "string"。数式・メモは持たない。
 * - media/macros/drawings は空配列、unsupported=false（プレーンテキストは必ず解釈できる）。
 */
export function delimitedToSpreadsheetModel(rows: string[][], sheetName: string): SpreadsheetModel {
  let maxCols = 0;
  for (const r of rows) if (r.length > maxCols) maxCols = r.length;

  const cells: CellModel[] = [];
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r];
    for (let c = 0; c < maxCols; c++) {
      // 短い行は空文字で右詰めパディング（矩形化）。
      const value = c < row.length ? row[c] : "";
      cells.push({
        addr: `${colNumToLetter(c + 1)}${r + 1}`,
        row: r + 1,
        col: c + 1,
        value,
        kind: value === "" ? "empty" : "string",
      });
    }
  }

  return {
    sheets: [{ name: sheetName, index: 0, cells }],
    media: [],
    macros: [],
    drawings: [],
    unsupported: false,
  };
}
