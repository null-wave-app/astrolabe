/**
 * ブランチ差分ビューアーの「差分内を検索」ヒットをハイライトするための小さな純関数群。
 *
 * Monaco を巻き込む BranchDiffModal 本体から切り出しておき（diffTarget.ts と同じ方針）、
 * テストが monaco-editor を import せずに単体で叩けるようにする。
 */

/** 正規表現の特殊文字をエスケープしてリテラル一致にする。 */
export function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * 差分内検索のハイライト用 RegExp を作る。flags は global+ignoreCase 固定
 * （splitHighlight が exec ループで全ヒットを走査するため global が必須）。
 * - regex=false: term をリテラルとして扱う（特殊文字はエスケープ）。
 * - regex=true : term を JS 正規表現として解釈。不正な式なら null を返す
 *   （＝ハイライトしない。クラッシュさせない）。
 * 空（空白のみ含む）term も null。
 */
export function buildHighlightRegex(term: string, regex: boolean): RegExp | null {
  if (!term.trim()) return null;
  try {
    return regex ? new RegExp(term, "gi") : new RegExp(escapeRegExp(term), "gi");
  } catch {
    return null;
  }
}

export interface HighlightSegment {
  text: string;
  /** true ならこの segment は検索ヒット（<mark> で囲む対象）。 */
  match: boolean;
}

/**
 * text を re のマッチ箇所で分割する。マッチ部分は match:true、それ以外は match:false。
 * - re は global 前提（buildHighlightRegex が付与）。lastIndex はここで 0 に戻すので、
 *   呼び出し側は同じ RegExp を使い回してよい。
 * - 空マッチ（例: /a*​/ や /(?:)/）は lastIndex を 1 進めて無限ループを防ぐ。
 * - re が null、または text が空のときは全体を単一の非マッチ segment で返す。
 */
export function splitHighlight(text: string, re: RegExp | null): HighlightSegment[] {
  if (!re || text === "") return [{ text, match: false }];
  const segs: HighlightSegment[] = [];
  re.lastIndex = 0;
  let last = 0;
  let guard = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (guard++ > 100000) break; // 病的な入力に対する保険。
    if (m[0] === "") {
      re.lastIndex += 1;
      if (re.lastIndex > text.length) break;
      continue;
    }
    if (m.index > last) segs.push({ text: text.slice(last, m.index), match: false });
    segs.push({ text: m[0], match: true });
    last = m.index + m[0].length;
  }
  if (last < text.length) segs.push({ text: text.slice(last), match: false });
  if (segs.length === 0) segs.push({ text, match: false });
  return segs;
}

/**
 * ref が「スタッシュのベース側」っぽいか。stash@{n}^1（＝そのスタッシュを作成した時点の
 * 状態＝スタッシュの変更を含まない側）や、その他 `stash@{...}` を含む ref を検出して、
 * ⓘ の説明ヒントを出すかどうかの判定に使う。
 */
export function looksLikeStashBase(ref: string | null | undefined): boolean {
  if (!ref) return false;
  return /^stash@\{\d+\}\^1$/.test(ref) || ref.includes("stash@{");
}
