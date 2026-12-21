// HTML プレビューの「差分オーバーレイ(実験的)」用の純関数群。
//
// htmlDiffGutter.ts はソース HTML を行単位で diff した「近似の目安」(レンダリング後の
// 位置とは対応しない)。こちらは逆のアプローチを取る: レンダリング後の DOM 要素そのものを
// diff し、そのノードを実際にレンダリングされた iframe の中から `resolveNodePath` で
// 再特定して `getBoundingClientRect()` を取る(呼び出し側は HtmlPreviewView)。位置の
// 対応は「本物のレイアウト座標」なので、行diff→割合マッピングより原理的に正確になる。
//
// ただしノードの対応付け自体はヒューリスティック(後述)であり、次のような限界がある:
// - 兄弟要素の並び替え/移動は「削除+追加」として現れる(同一ノードの移動として検出しない)。
// - 動的に JS が生成する内容は対象外(sandbox 内で <script> は実行されないため、
//   srcDoc をそのまま流し込んだ静的 HTML のみが対象)。
// - タグ名+同タグ内での兄弟インデックスという位置ベースの対応付けなので、ある要素の
//   前に同タグの兄弟が 1 個増える/減るだけで、それより後ろの兄弟の「パス」が全部ズレる
//   (=大量の removed/added に見えることがある)。実運用では「大きな構造変更ほど雑になる」
//   トレードオフとして許容する(v1)。

/**
 * 要素を再特定するための位置ベースのパス。
 * ルート(document.documentElement)から `タグ名:同タグ内での兄弟インデックス` を
 * "/" で連結したもの。例: "html:0/body:0/div:2/p:0"。
 * DOM 構造が同じであれば `resolveNodePath` で同じ要素に戻れる。
 */
export type NodePath = string;

export interface HtmlNodeDiff {
  /** new 側にのみ存在するノードのパス(new 側ドキュメントで resolve する)。
   * 追加されたノードの子孫は含めない(親が added なら子は個別に列挙しない)。 */
  added: NodePath[];
  /** old 側にのみ存在するノードのパス(old 側ドキュメントで resolve する)。
   * 削除されたノードの子孫は含めない。 */
  removed: NodePath[];
  /** old/new 双方に(パスとして)存在するが、内容シグネチャ(タグ+属性+直下テキスト)が
   * 異なるノードのパス。new 側ドキュメントで resolve する想定。 */
  modified: NodePath[];
}

/** パスの1セグメント "tag:index" を組み立てる。 */
function segmentFor(el: Element): string {
  const tag = el.tagName.toLowerCase();
  let index = 0;
  let sib = el.previousElementSibling;
  while (sib) {
    if (sib.tagName.toLowerCase() === tag) index++;
    sib = sib.previousElementSibling;
  }
  return `${tag}:${index}`;
}

/**
 * 要素の「内容シグネチャ」: タグ名 + ソート済み属性一覧 + 直下の子テキストノードの
 * 連結(空白正規化)。子要素の中身までは含めない(それらは個別のノードとして
 * 別途 added/removed/modified 判定される)ので、比較コストは要素あたり一定。
 */
function contentSignature(el: Element): string {
  const attrs = Array.from(el.attributes)
    .map((a) => `${a.name}=${a.value}`)
    .sort()
    .join(",");
  let text = "";
  for (const child of Array.from(el.childNodes)) {
    if (child.nodeType === 3 /* Node.TEXT_NODE */) text += child.textContent ?? "";
  }
  text = text.replace(/\s+/g, " ").trim();
  return `${el.tagName.toLowerCase()}|${attrs}|${text}`;
}

/** ルート要素配下を先行順(親→子)で辿り、パス→要素 の対応表を作る。
 * 先行順にしておくことで、後段の added/removed 判定が「祖先が確定してから子孫を見る」
 * 順序で処理できる(祖先のパスが必ず子孫より先に登場する)。 */
function collectPaths(root: Element): Map<NodePath, Element> {
  const map = new Map<NodePath, Element>();
  const visit = (el: Element, parentPath: string) => {
    const seg = segmentFor(el);
    const path = parentPath ? `${parentPath}/${seg}` : seg;
    map.set(path, el);
    for (const child of Array.from(el.children)) visit(child, path);
  };
  visit(root, "");
  return map;
}

/** path の祖先パスのいずれかが set に含まれるか(=既に added/removed 済みの
 * ノードの子孫か)を判定する。 */
function hasAncestorIn(path: NodePath, set: Set<NodePath>): boolean {
  const segments = path.split("/");
  for (let i = segments.length - 1; i > 0; i--) {
    if (set.has(segments.slice(0, i).join("/"))) return true;
  }
  return false;
}

/**
 * 旧/新 HTML 文字列を DOMParser でパースし、要素ノード単位で構造 diff する。
 * - added: new にのみ存在するパス(祖先が既に added ならその子孫は列挙しない)。
 * - removed: old にのみ存在するパス(同上)。
 * - modified: 両方に存在する同一パスで内容シグネチャが異なるもの。
 * レイアウトには一切依存しない(getBoundingClientRect 等は呼ばない)ので決定的にテストできる。
 */
export function diffHtmlTrees(oldHtml: string, newHtml: string): HtmlNodeDiff {
  const parser = new DOMParser();
  const oldRoot = parser.parseFromString(oldHtml, "text/html").documentElement;
  const newRoot = parser.parseFromString(newHtml, "text/html").documentElement;
  if (!oldRoot || !newRoot) return { added: [], removed: [], modified: [] };

  const oldMap = collectPaths(oldRoot);
  const newMap = collectPaths(newRoot);

  const added: NodePath[] = [];
  const addedSet = new Set<NodePath>();
  for (const path of newMap.keys()) {
    if (oldMap.has(path)) continue;
    if (hasAncestorIn(path, addedSet)) continue;
    added.push(path);
    addedSet.add(path);
  }

  const removed: NodePath[] = [];
  const removedSet = new Set<NodePath>();
  for (const path of oldMap.keys()) {
    if (newMap.has(path)) continue;
    if (hasAncestorIn(path, removedSet)) continue;
    removed.push(path);
    removedSet.add(path);
  }

  const modified: NodePath[] = [];
  for (const [path, oldEl] of oldMap) {
    const newEl = newMap.get(path);
    if (!newEl) continue;
    if (contentSignature(oldEl) !== contentSignature(newEl)) modified.push(path);
  }

  return { added, removed, modified };
}

/**
 * 旧/新 HTML 文字列を比較し、両方に同一パスで存在し、かつ内容シグネチャも変わっていない
 * (=変更されていない)ノードのパス一覧を先行順で返す。SideBySide のスクロール同期で、
 * 「両側で同じ内容が同じ高さに来る」ように揃えるためのアンカー候補として使う
 * (scrollAnchor.ts 参照)。diffHtmlTrees と同じ位置ベースのヒューリスティックなので、
 * 大きな構造変更があるとマッチする数が減る/ズレることがある(冒頭のコメント参照)。
 */
export function findMatchedAnchorPaths(oldHtml: string, newHtml: string): NodePath[] {
  const parser = new DOMParser();
  const oldRoot = parser.parseFromString(oldHtml, "text/html").documentElement;
  const newRoot = parser.parseFromString(newHtml, "text/html").documentElement;
  if (!oldRoot || !newRoot) return [];

  const oldMap = collectPaths(oldRoot);
  const newMap = collectPaths(newRoot);
  const matched: NodePath[] = [];
  for (const [path, oldEl] of oldMap) {
    const newEl = newMap.get(path);
    if (!newEl) continue;
    if (contentSignature(oldEl) !== contentSignature(newEl)) continue;
    matched.push(path);
  }
  return matched;
}

/**
 * `modified` から「他の変更ノード(added/removed/modified)の真祖先になっているコンテナ」を
 * 取り除いたものを返す。
 *
 * modified は該当ノード「自身」の内容シグネチャ(タグ+属性+直下テキスト)が変わったこと
 * だけを意味し、その子孫の変更は各自 added/removed/modified に別途入る(diffHtmlTrees の
 * 定義)。そのため、直下テキストが変わっただけの <body> や <div> が modified に入り、かつ
 * その中に変更された子孫(例: <pre>)があると、オーバーレイのパス集合が
 *   [親コンテナ(modified), 子(modified)…]
 * になる。この集合を coalesceToBlocks に渡すと dedupeToMaximal が「子はコンテナの子孫」と
 * みなしてコンテナだけ残し、子孫の箱を消す。コンテナが <body>/<html> だと inject 側で
 * root として除外され、結果「箱が1つも出ない」不具合になる(実データ licenses.html:
 * ライセンス文が body の直下テキストとしても存在し、文言変更で body 自身が modified 化 →
 * pre:0/pre:1 を吸収 → body に丸まって root 除外、で顕在化)。
 *
 * コンテナ自身の(直下テキスト等の)変更は、その中の子孫の箱に情報を譲る形にして落とす。
 * 変更された子孫を持たない「葉」の modified はそのまま残す(単独の要素変更として箱を出す)。
 */
export function pruneContainerModified(diff: HtmlNodeDiff): NodePath[] {
  const all = [...diff.added, ...diff.removed, ...diff.modified];
  return diff.modified.filter((m) => !all.some((c) => c !== m && c.startsWith(`${m}/`)));
}

/**
 * `pruneContainerModified` が落とす側 =「他の変更の真祖先になっている modified コンテナ」を返す。
 * これらは要素全体を箱で囲む(全面矩形/root 除外になる)のではなく、**そのコンテナの直下
 * テキストノードだけ**を Range で囲むべき対象(コンテナ自身が modified 化するのは attrs か
 * 直下テキストの変化であり、変更された子孫は別途要素として箱が付くため)。実データ
 * licenses.html では、ライセンス文が <body> 直下テキストとしても存在し、その文言変更で
 * <body> が modified 化する。従来はコンテナごと捨てていた(pruneContainerModified)ため
 * この直下テキストの変更に箱が付かず、スペーサー(findMatchedAnchorPaths ベースの別ロジック)
 * だけが隙間を検出して「箱は無いのにスペーサーだけ入る」不一致になっていた。テキストラン用
 * ターゲットとして拾い直すことで、要素の箱と直下テキストの箱を同じ overlay 経路で統一する。
 */
export function containerModifiedPaths(diff: HtmlNodeDiff): NodePath[] {
  const all = [...diff.added, ...diff.removed, ...diff.modified];
  return diff.modified.filter((m) => all.some((c) => c !== m && c.startsWith(`${m}/`)));
}

/**
 * overlay のパス集合内で「要素の箱」ではなく「その要素の直下テキストノードの箱(Range)」を
 * 意味するターゲットを表す前置エンコード。パス文字列(`tag:index` を "/" で連ねたもの)の
 * 先頭に付ける。coalesceToBlocks には渡さず(要素の丸め対象ではない)、注入側とジャンプ側
 * だけがこの接頭辞を解釈する(stripTextTarget で素の NodePath に戻してから resolveNodePath)。 */
export const TEXT_TARGET_PREFIX = "text::";
export function textTargetPath(path: NodePath): string {
  return `${TEXT_TARGET_PREFIX}${path}`;
}
export function isTextTarget(p: string): boolean {
  return p.startsWith(TEXT_TARGET_PREFIX);
}
export function stripTextTarget(p: string): NodePath {
  return isTextTarget(p) ? p.slice(TEXT_TARGET_PREFIX.length) : p;
}

/** path の親パス(1セグメント減らしたもの)。ルート("tag:idx" の1セグメントのみ)には
 * 親が無いので null を返す。 */
function parentOf(path: NodePath): NodePath | null {
  const sep = path.lastIndexOf("/");
  return sep === -1 ? null : path.slice(0, sep);
}

/** candidate が path の祖先(自分自身は除く、真の祖先)かどうか。 */
function isAncestorOf(candidate: NodePath, path: NodePath): boolean {
  return candidate !== path && path.startsWith(`${candidate}/`);
}

/** 集合の中から「他のどれかの子孫であるパス」を除去し、祖先だけが残る極大集合にする。 */
function dedupeToMaximal(paths: NodePath[]): NodePath[] {
  const uniq = Array.from(new Set(paths));
  return uniq.filter((p) => !uniq.some((q) => isAncestorOf(q, p)));
}

/**
 * 変更ノードのパス群を、それらを覆う最小限の「ブロック」パス集合へ縮約する
 * (Inline/ブリンク表示用: ノード単位で細かくボックスを打つと数が多すぎて見づらいため)。
 *
 * アルゴリズム(決定的・べき等):
 * 1. 祖先/子孫関係を持つパスは、祖先だけを残す(子孫は祖先のボックスに含まれるとみなす)。
 * 2. 同じ親を持つパスが2つ以上残っていたら、それらをまとめてその親パス1個に置き換える
 *    (=「最小の共通祖先」に丸める)。置き換えでできた親パスが、さらに上の階層で
 *    別の要素と同じ親を共有することがあるので、これ以上まとめられなくなるまで
 *    (1)(2) を繰り返す(不動点に達したら終了)。
 * ルート要素(親を持たないパス)はそれ以上まとめようがないのでそのまま残す。
 *
 * minMergedSegments(既定 3): 丸めた結果のブロックパスは最低このセグメント数を持つ、
 * つまり `html:0`(1) や `html:0/body:0`(2)まで巻き上げない。これが無いと、body 直下の
 * 変更ブロックが複数あるだけで body:0 一個へ丸まってしまい、呼び出し側(useOverlayBoxes)が
 * html/body をルート級として除外するため「オーバーレイ枠が1つも出ない」不具合になる
 * (実データ licenses.html で発生。SBS は非 coalesce のノード単位なので無関係だった)。
 * body 直下(セグメント3)より浅い親には丸めないことで、トップレベルの各変更ブロックは
 * それぞれ独立した枠を持つ。
 */
export function coalesceToBlocks(paths: NodePath[], minMergedSegments = 3): NodePath[] {
  let current = dedupeToMaximal(paths);
  for (;;) {
    const byParent = new Map<NodePath, NodePath[]>();
    for (const p of current) {
      const parent = parentOf(p);
      if (parent === null) continue;
      // html/body など浅すぎる親には巻き上げない(ルート級はオーバーレイで除外されるため)。
      if (parent.split("/").length < minMergedSegments) continue;
      const list = byParent.get(parent);
      if (list) list.push(p);
      else byParent.set(parent, [p]);
    }
    const parentsToMerge = new Set<NodePath>();
    for (const [parent, children] of byParent) {
      if (children.length >= 2) parentsToMerge.add(parent);
    }
    if (parentsToMerge.size === 0) break;

    const next: NodePath[] = [...parentsToMerge];
    for (const p of current) {
      const parent = parentOf(p);
      if (parent !== null && parentsToMerge.has(parent)) continue;
      next.push(p);
    }
    current = dedupeToMaximal(next);
  }
  return current.sort();
}

/** Inline マージ表示(オーバーレイ ON の Inline)で、削除ブロックを「元あった位置」に
 * 赤い差し込みマーカーとして描くための計画1件。新側レンダに削除要素は存在しないので、
 * 直前の共通アンカー(新側にも在る不変要素)を基準に注入位置を決める。 */
export interface RemovedMarker {
  /** 旧ツリー上の削除ブロックのパス(キー/デバッグ用)。 */
  removedPath: NodePath;
  /** 注入の基準にする共通アンカーのパス(旧/新どちらでも同一パスで解決できる)。
   * null = 直前に共通アンカーが無い(削除ブロックが先頭側)→ body 先頭に入れる。 */
  anchorPath: NodePath | null;
  /** anchor に対する挿入位置。"afterend"=アンカーの直後(兄弟として)、
   * "afterbegin"=アンカーの先頭子として(アンカーが削除ブロックの祖先だった場合の近似)。
   * anchorPath が null のときは body の "afterbegin" 相当として扱う。 */
  position: "afterend" | "afterbegin";
  /** 削除された要素のタグ名(小文字)。ラベル「削除: <tag>」用。 */
  tag: string;
}

/**
 * Inline マージ表示用に、削除ブロック群を新側レンダのどこへ赤マーカーとして差し込むかを
 * 計画する純関数(DOM レイアウトには依存しない=決定的にテストできる)。
 *
 * 手順:
 * 1. 旧 HTML を parse し、先行順(pre-order)の全要素パス列を得る。
 * 2. 各削除ブロック R について、先行順で R より前にある「共通アンカー(matchedPaths に
 *    含まれるパス)」のうち最も近いものを anchor とする。
 * 3. anchor が R の祖先なら "afterbegin"(アンカー要素の先頭に入れて「この中にあった」を
 *    近似)、そうでなければ "afterend"(アンカーの直後=だいたい元の位置)とする。
 * 4. 直前に共通アンカーが無ければ anchor=null(body 先頭)。
 *
 * ソート済み(先行順)で返すので、呼び出し側はこの順に注入すれば元の並びを保てる。
 */
export function planRemovedMarkers(
  oldHtml: string,
  removedBlockPaths: NodePath[],
  matchedPaths: NodePath[],
): RemovedMarker[] {
  if (removedBlockPaths.length === 0) return [];
  const parser = new DOMParser();
  const oldRoot = parser.parseFromString(oldHtml, "text/html").documentElement;
  if (!oldRoot) return [];

  const oldMap = collectPaths(oldRoot);
  const preorder = Array.from(oldMap.keys());
  const indexOf = new Map<NodePath, number>();
  preorder.forEach((p, i) => indexOf.set(p, i));
  const matchedSet = new Set(matchedPaths);

  const markers: RemovedMarker[] = [];
  for (const removedPath of removedBlockPaths) {
    const el = oldMap.get(removedPath);
    const idx = indexOf.get(removedPath);
    if (!el || idx === undefined) continue;
    let anchorPath: NodePath | null = null;
    for (let j = idx - 1; j >= 0; j--) {
      if (matchedSet.has(preorder[j])) {
        anchorPath = preorder[j];
        break;
      }
    }
    const position: RemovedMarker["position"] =
      anchorPath !== null && isAncestorOf(anchorPath, removedPath) ? "afterbegin" : "afterend";
    markers.push({ removedPath, anchorPath, position, tag: el.tagName.toLowerCase() });
  }
  // 先行順に並べて返す(注入順=元の出現順を保つ)。
  markers.sort((a, b) => (indexOf.get(a.removedPath) ?? 0) - (indexOf.get(b.removedPath) ?? 0));
  return markers;
}

/**
 * `diffHtmlTrees` が返した NodePath から、実際にレンダリングされた(same-origin
 * アクセス可能な) iframe の `contentDocument` 上で対応する要素を再特定する。
 * パスの各セグメントを子要素の中から `タグ名 + 同タグ内インデックス` で辿るだけなので、
 * 対象ドキュメントの DOM 構造が diff 対象と同じ(=diff に使った HTML と同じ HTML が
 * ロードされている)前提が崩れると null を返す(構造がズレていれば安全側に諦める)。
 */
export function resolveNodePath(doc: Document, path: NodePath): Element | null {
  const segments = path.split("/");
  let current: Element | null = doc.documentElement;
  for (let i = 0; i < segments.length; i++) {
    if (!current) return null;
    const sep = segments[i].lastIndexOf(":");
    if (sep === -1) return null;
    const tag = segments[i].slice(0, sep);
    const index = Number(segments[i].slice(sep + 1));
    if (i === 0) {
      if (current.tagName.toLowerCase() !== tag) return null;
      continue;
    }
    let count = -1;
    let found: Element | null = null;
    for (const child of Array.from(current.children)) {
      if (child.tagName.toLowerCase() === tag) {
        count++;
        if (count === index) {
          found = child;
          break;
        }
      }
    }
    current = found;
  }
  return current;
}
