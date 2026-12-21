// HtmlPreviewView の SideBySide 用、アンカーベースのスクロール同期のための純粋関数群。
//
// 今までの「スクロール位置の割合(0〜1)を相手側にそのままコピーする」同期は、旧/新で
// レンダリング後の高さが違うと内容がズレる(例: 旧が新より2倍長いと、旧を50%
// スクロールしても新はまだ内容の途中にしかいない)。そこで「両側に共通して存在し、
// 内容も変わっていない要素」をアンカーとして選び、アンカー基準で相手側の scrollTop を
// 求める(=同じ内容が左右で同じ高さに来るようにする)。
//
// DOM 操作(getBoundingClientRect 等)はこのファイルでは一切行わない。呼び出し側
// (HtmlPreviewView.tsx)が DOM から実測した数値だけをここに渡す。これにより、
// 「アンカーの間引き」「オフセット→相手側 scrollTop の算出」という純粋なロジックだけを
// jsdom/happy-dom 無しでもテストできる。

import type { NodePath } from "./htmlTreeDiff";

/** SideBySide スクロールの独立3設定(排他ではない)。htmlPreviewPrefs.ts の永続値と1:1。 */
export interface ScrollSettings {
  /** 左右スクロールを追従させる。 */
  scrollLink: boolean;
  /** 連動時にアンカー要素基準で「同じ内容を同じ高さに」揃える(OFF=割合同期)。 */
  anchorSync: boolean;
  /** 高さ揃えの詰め物(スペーサー)を注入する。連動とは独立。 */
  spacer: boolean;
}

/** ScrollSettings から、useSideBySideAlignment が実際に取る挙動を決める(純関数)。
 * - injectSpacers: スペーサーを注入するか(= spacer)。連動とは独立。
 * - attachListeners: スクロール同期リスナーを張るか(= scrollLink)。
 * - useAnchor: 縦同期をアンカー基準で行うか(= scrollLink && anchorSync。連動 OFF なら
 *   同期自体しないので false。連動 ON でアンカー OFF なら割合同期)。 */
export interface SyncPlan {
  injectSpacers: boolean;
  attachListeners: boolean;
  useAnchor: boolean;
}

export function resolveSyncPlan(s: ScrollSettings): SyncPlan {
  return {
    injectSpacers: s.spacer,
    attachListeners: s.scrollLink,
    useAnchor: s.scrollLink && s.anchorSync,
  };
}

/**
 * マッチした(旧/新で同一パス・内容も変わっていない)ノードパス群から、スクロール同期の
 * アンカーとして使う代表点を間引いて選ぶ。数が多すぎても同期の精度は上がらず、
 * 実測(getBoundingClientRect)のコストが増えるだけなので、上限 maxAnchors 個まで
 * 均等間引きする(先頭・末尾を含む決定的な等間隔サンプリング)。
 *
 * @param matchedPaths 間引き前の候補パス一覧(先行順を想定)。
 * @param maxAnchors 残す個数の上限(既定 40)。
 */
export function selectAnchorPaths(matchedPaths: NodePath[], maxAnchors = 40): NodePath[] {
  if (maxAnchors <= 0) return [];
  if (matchedPaths.length <= maxAnchors) return matchedPaths;
  if (maxAnchors === 1) return [matchedPaths[0]];

  const lastIndex = matchedPaths.length - 1;
  const picked: NodePath[] = [];
  for (let i = 0; i < maxAnchors; i++) {
    const idx = Math.round((i * lastIndex) / (maxAnchors - 1));
    picked.push(matchedPaths[idx]);
  }
  return Array.from(new Set(picked));
}

/** 1個のアンカーの、from 側/to 側それぞれのドキュメント内「絶対」上端位置(px)。
 * 「絶対」= getBoundingClientRect().top + そのドキュメントの現在の scrollTop、
 * つまり現在のスクロール位置に依存しない、ドキュメント先頭からの距離。 */
export interface AnchorOffset {
  from: number;
  to: number;
}

/**
 * from 側の scrollTop から、アンカー群を使って to 側の scrollTop を求める。
 * - アンカーは from 昇順でなくてよい(内部でソートする)。
 * - fromScrollTop を挟む前後2点のアンカーを見つけ、その区間内での位置の割合を
 *   to 側の対応区間にそのまま適用する(線形補間)。これにより、直前アンカーの
 *   すぐ下に見えている内容が、相手側でも同じアンカーのすぐ下に見えるようになる。
 * - fromScrollTop がアンカー群の外側(先頭より手前 / 末尾より後ろ)のときは、
 *   最寄りのアンカーからの差分をそのまま 1:1 で外挿する(等倍近似)。
 * - アンカーが1つも無いときは null を返す(呼び出し側が比率同期にフォールバックする)。
 */
export function anchorScrollTop(anchors: AnchorOffset[], fromScrollTop: number): number | null {
  if (anchors.length === 0) return null;
  const sorted = [...anchors].sort((a, b) => a.from - b.from);
  if (sorted.length === 1) {
    const a = sorted[0];
    return a.to + (fromScrollTop - a.from);
  }

  // fromScrollTop 以下にある最後のアンカーの index(全アンカーより手前なら -1)。
  let lo = -1;
  for (let i = 0; i < sorted.length; i++) {
    if (sorted[i].from <= fromScrollTop) lo = i;
    else break;
  }

  if (lo === -1) {
    const a = sorted[0];
    return a.to + (fromScrollTop - a.from);
  }
  if (lo === sorted.length - 1) {
    const a = sorted[lo];
    return a.to + (fromScrollTop - a.from);
  }
  const a = sorted[lo];
  const b = sorted[lo + 1];
  const span = b.from - a.from;
  const frac = span > 0 ? (fromScrollTop - a.from) / span : 0;
  return a.to + frac * (b.to - a.to);
}

// ── スペーサー方式(Ver2)の高さ揃え ──────────────────────────────────────────
//
// アンカー同期(Ver1、上記)は DOM を一切変更せず、スクロールのたびに相手側の
// scrollTop を計算し直す。スペーサー方式はその逆で、隣接するアンカー区間ごとに
// 旧/新の高さの差を測り、短い側のアンカー直後にダミーの空白要素を挿入して、
// 両側の対応するアンカーが「常に同じ y 座標」に来るようレイアウト自体を揃える
// (一度挿入すれば、その後はスクロール量をそのまま 1:1 でコピーするだけで揃う)。

/** 挿入すべきスペーサー1個分の指示。DOM 操作(実際の挿入)は呼び出し側が行う。 */
export interface SpacerPlacement {
  /** どちら側(短い方)にスペーサーを挿入するか。"old" = 旧(変更前)側、"new" = 新(変更後)側。 */
  side: "old" | "new";
  /** anchors 配列の何番目の要素の直後(afterend)に挿入するか(=区間の開始アンカー)。 */
  afterAnchorIndex: number;
  /** 挿入するスペーサーの高さ(px)。 */
  height: number;
}

/**
 * 隣接するアンカー間の区間ごとに、旧/新どちらの区間が短いかを比較し、短い側に挿入すべき
 * スペーサーの配置(挿入位置=区間開始アンカーの直後、高さ=区間高さの差)を求める
 * (純粋関数、DOM 非依存)。
 *
 * @param anchors 実測済みの絶対上端位置(oldTop/newTop、ドキュメント先頭からの px)を
 *   oldTop 昇順(=旧ドキュメントでの出現順)で並べたもの。呼び出し側が両ドキュメントで
 *   解決できたアンカーだけを渡すこと。
 * @param minDiff 区間高さの差がこの値未満なら無視する(既定 1px。サブピクセルの丸め誤差で
 *   意味の無いスペーサーを出し続けないため)。
 */
export function computeSpacerPlacements(
  anchors: { oldTop: number; newTop: number }[],
  minDiff = 1,
): SpacerPlacement[] {
  const placements: SpacerPlacement[] = [];
  for (let i = 0; i < anchors.length - 1; i++) {
    const hOld = anchors[i + 1].oldTop - anchors[i].oldTop;
    const hNew = anchors[i + 1].newTop - anchors[i].newTop;
    const diff = hOld - hNew;
    if (Math.abs(diff) < minDiff) continue;
    if (diff > 0) {
      // 旧側の区間の方が長い(=新側が短い) → 新側にスペーサーを挿入して揃える。
      placements.push({ side: "new", afterAnchorIndex: i, height: diff });
    } else {
      placements.push({ side: "old", afterAnchorIndex: i, height: -diff });
    }
  }
  return placements;
}
