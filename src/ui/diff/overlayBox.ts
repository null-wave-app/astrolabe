// 差分オーバーレイの box を iframe の contentDocument 内に「ドキュメント座標」で注入する
// 新方式の純粋ヘルパ(DOM には触れない)。
//
// 旧方式は parent 側に viewport 相対の box 層を置き、ビューポート外の box を間引いていた。
// そのため「初期表示の折り返しより下にある変更ブロック」に box が付かず(スクロールして
// 再計算されるまで 0 個)、実データ licenses.html では Inline で変更3個すべてが折り返し下に
// あり box ゼロになった。新方式は same-origin の iframe doc 内に position:absolute の box を
// ドキュメント座標で貼るので、中身と一緒にスクロールし、間引きもスクロール再計算も不要。
//
// このファイルは座標変換・可視判定・style 文字列という純粋部分だけを持ち、単体テストする。

export type OverlayKind = "add" | "remove";

export interface BoxRect {
  top: number;
  left: number;
  width: number;
  height: number;
}

/** iframe doc 内へ注入する box を識別する属性(再計算/クリーンアップ時に一括除去)。 */
export const OVERLAY_ATTR = "data-astrolabe-overlay";
/** box に使う custom tag。div 等の実タグと衝突させないことで resolveNodePath の
 * 兄弟インデックス(タグ名で数える)を壊さない(spacer/removed マーカーと同じ方針)。 */
export const OVERLAY_TAG = "astrolabe-overlay";

/**
 * viewport 相対の矩形(getBoundingClientRect)+ 現在のスクロール量 → ドキュメント座標の矩形。
 * position:absolute で body に append した box は(位置指定のある祖先が無ければ)初期包含
 * ブロック=ドキュメント原点基準で配置され、中身と一緒にスクロールする。よってこの座標で
 * 貼れば、スクロールしても常に対象要素へ重なる。
 */
export function toDocumentRect(rect: BoxRect, scrollTop: number, scrollLeft: number): BoxRect {
  return {
    top: rect.top + scrollTop,
    left: rect.left + scrollLeft,
    width: rect.width,
    height: rect.height,
  };
}

/** 0 サイズ(未レイアウト/不可視)だけ弾く。画面外は弾かない(ドキュメント座標で貼るので
 * スクロールすれば見える)。旧 isDrawableOverlayRect のビューポート外間引きは廃止。 */
export function isVisibleBox(rect: BoxRect): boolean {
  return rect.width > 0 && rect.height > 0;
}

const BORDER: Record<OverlayKind, string> = {
  // 緑=追加、赤(破線)=削除。app CSS は iframe doc に効かないのでインラインで色を直接指定。
  add: "border:2px solid #22c55e;background:rgba(34,197,94,0.15);",
  remove: "border:2px dashed #ef4444;background:rgba(239,68,68,0.15);",
};

/** iframe doc 内に貼る box のインライン style 文字列。 */
export function overlayBoxStyle(kind: OverlayKind, rect: BoxRect): string {
  return (
    "position:absolute;box-sizing:border-box;pointer-events:none;margin:0;padding:0;" +
    "border-radius:2px;z-index:2147483000;" +
    `top:${rect.top}px;left:${rect.left}px;` +
    `width:${Math.max(rect.width, 2)}px;height:${Math.max(rect.height, 2)}px;` +
    BORDER[kind]
  );
}
