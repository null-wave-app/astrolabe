// HTML プレビューの「差分ガター」用の純関数群。
// サンドボックスされた iframe (sandbox="") の中身には一切手を入れず、その外側に
// 確保した細い列に赤/緑/amber のバーを描くことで「だいたいこのあたりに変更がある」
// ことを示す。iframe に注入しないので CSS 分離(サンドボックス)は崩さない。
//
// 旧/新 HTML ソースを行単位でざっくり diff し(markdownDiff.ts の diffMarkdownBlocks と
// 同じ LCS アンカー方式)、変更のあった行範囲を旧側/新側それぞれ [0,1] の縦方向の割合
// (fraction)にマッピングする。実際に描画された HTML の行と正確に対応するわけではない
// (レンダリング後のレイアウトは行番号と無関係になる)ため、あくまで近似的な目安。

export type GutterBarKind = "added" | "removed" | "modified";

export interface GutterBar {
  /** ガター全高に対する開始位置の割合 (0..1) */
  startFrac: number;
  /** ガター全高に対する終了位置の割合 (startFrac 以上, 0..1) */
  endFrac: number;
  kind: GutterBarKind;
}

export interface HtmlDiffGutters {
  /** 変更前(old) 側ソースの行位置に対応するバー列 */
  oldBars: GutterBar[];
  /** 変更後(new) 側ソースの行位置に対応するバー列 */
  newBars: GutterBar[];
}

/**
 * 旧/新 HTML ソース文字列を行単位で LCS アンカー方式に diff し、変更のあった行範囲を
 * 旧側/新側それぞれのバー列にする。
 * - アンカー(完全一致する行)の間に残った旧のみの行 → removed(旧側バーのみ)。
 * - アンカーの間に残った新のみの行 → added(新側バーのみ)。
 * - 両方に残った行(数が食い違う置換区間) → modified(旧側・新側の両方にバー)。
 * 空文字列(新規/削除ファイル)は行数 0 として扱い、もう片方の全体が 1 本の
 * added/removed バーになる。
 */
export function computeHtmlDiffGutters(oldText: string, newText: string): HtmlDiffGutters {
  const oldLines = oldText === "" ? [] : oldText.split(/\r\n|\r|\n/);
  const newLines = newText === "" ? [] : newText.split(/\r\n|\r|\n/);
  const m = oldLines.length;
  const n = newLines.length;

  if (m === 0 && n === 0) return { oldBars: [], newBars: [] };

  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] =
        oldLines[i] === newLines[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  const matches: { oi: number; nj: number }[] = [];
  let ai = 0;
  let aj = 0;
  while (ai < m && aj < n) {
    if (oldLines[ai] === newLines[aj]) {
      matches.push({ oi: ai, nj: aj });
      ai++;
      aj++;
    } else if (dp[ai + 1][aj] >= dp[ai][aj + 1]) {
      ai++;
    } else {
      aj++;
    }
  }

  const oldBars: GutterBar[] = [];
  const newBars: GutterBar[] = [];
  const oldTotal = Math.max(m, 1);
  const newTotal = Math.max(n, 1);

  let oi = 0;
  let nj = 0;
  const emitGap = (oEnd: number, nEnd: number) => {
    const oCount = oEnd - oi;
    const nCount = nEnd - nj;
    if (oCount > 0 || nCount > 0) {
      const kind: GutterBarKind = oCount > 0 && nCount > 0 ? "modified" : oCount > 0 ? "removed" : "added";
      if (oCount > 0) oldBars.push({ startFrac: oi / oldTotal, endFrac: oEnd / oldTotal, kind });
      if (nCount > 0) newBars.push({ startFrac: nj / newTotal, endFrac: nEnd / newTotal, kind });
    }
    oi = oEnd;
    nj = nEnd;
  };

  for (const mt of matches) {
    emitGap(mt.oi, mt.nj);
    oi = mt.oi + 1;
    nj = mt.nj + 1;
  }
  emitGap(m, n);

  return { oldBars, newBars };
}
