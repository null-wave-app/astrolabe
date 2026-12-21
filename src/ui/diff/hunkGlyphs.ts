import type { DiffHunk } from "../../domain/diff";

/**
 * hunk の「最初の変更行」を modified 側（新ファイル）の 1-based 行番号で返す。
 * Monaco の modified エディタのグリフマージンに hunk ステージ用マーカーを置く位置に使う。
 *
 * 先頭の context 行は new 側の行番号を進める。最初に現れた add/del 行の new 側行を返す
 * （del が先頭なら、その削除位置に対応する new 側行 = それまでに進めた行番号）。
 * 変更行が 1 つも無い（純 context; modified hunk では通常あり得ない）場合は newStart。
 *
 * Monaco の diff エディタは original/modified の全文から自前で差分を計算するが、
 * modified 側の行番号は git diff の new 側行番号と一致する（同じ modified テキストのため）。
 */
export function hunkFirstChangedNewLine(hunk: DiffHunk): number {
  let line = hunk.newStart;
  for (const l of hunk.lines) {
    if (l.kind === "context") {
      line += 1;
      continue;
    }
    return line;
  }
  return hunk.newStart;
}
