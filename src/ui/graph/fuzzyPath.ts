/**
 * 検索モーダルの「パス」欄の fuzzy ファイルファインダー用、依存ゼロの
 * サブシーケンス照合ヘルパ。workspace.listFiles() の全パスに対し、入力文字が
 * その順序で（連続でなくても）出現するものを候補とし、「どれだけ詰まって
 * 一致したか（compactness）」でランク付けする。
 *
 * 巨大リポジトリでもキー入力ごとに全件走査するため、呼び出し側で結果件数を
 * cap（既定 50）し、useMemo でメモ化する前提。
 */

/** クエリ q が target のサブシーケンスなら「小さいほど良い」スコアを返す。非一致は null。
 *
 * スコアは compactness 重視:
 *   - 一致文字どうしの隙間（gaps）が大きいほど悪い（散らばった一致を下げる）
 *   - 最初の一致位置（firstIdx）が後ろほど僅かに悪い（前方一致を優先）
 *   - ファイル名部分（最後の "/" 以降）での一致はボーナス（ディレクトリ名だけの
 *     たまたま一致より、ファイル名に効く一致を上げる）
 * すべて大文字小文字を無視する。
 */
export function fuzzyScore(query: string, target: string): number | null {
  const q = query.toLowerCase();
  const t = target.toLowerCase();
  if (q.length === 0) return 0;

  const basenameStart = t.lastIndexOf("/") + 1;

  let ti = 0;
  let firstIdx = -1;
  let prevIdx = -1;
  let gaps = 0;
  let inBasename = 0;

  for (let qi = 0; qi < q.length; qi++) {
    const ch = q[qi];
    let found = -1;
    while (ti < t.length) {
      if (t[ti] === ch) {
        found = ti;
        ti++;
        break;
      }
      ti++;
    }
    if (found === -1) return null;
    if (firstIdx === -1) firstIdx = found;
    if (prevIdx !== -1) gaps += found - prevIdx - 1;
    if (found >= basenameStart) inBasename++;
    prevIdx = found;
  }

  // 隙間を強めに、開始位置を弱めにペナルティ。ファイル名での一致文字ぶんだけ加点。
  return gaps * 3 + firstIdx - inBasename * 2;
}

export interface FuzzyPathMatch {
  path: string;
  score: number;
}

/**
 * paths を query で fuzzy 絞り込みし、スコア昇順（良い順）に最大 limit 件返す。
 * query が空なら先頭から limit 件をそのまま返す（初回フォーカス時の一覧用）。
 * 同スコアはパスが短いものを優先（より的確な一致に見えやすい）。
 */
export function filterPaths(query: string, paths: readonly string[], limit = 50): string[] {
  const q = query.trim();
  if (q.length === 0) return paths.slice(0, limit);

  const matches: FuzzyPathMatch[] = [];
  for (const path of paths) {
    const score = fuzzyScore(q, path);
    if (score !== null) matches.push({ path, score });
  }
  matches.sort((a, b) => a.score - b.score || a.path.length - b.path.length);
  return matches.slice(0, limit).map((m) => m.path);
}
