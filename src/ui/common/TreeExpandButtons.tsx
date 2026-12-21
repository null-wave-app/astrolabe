import { tr } from "../../lib/i18n";
/**
 * ツリーの「すべて折りたたむ / すべて展開」ボタン 2 個組。
 *
 * 閲覧モードの Explorer ヘッダと Staging の Unstaged / Staged ヘッダで同じものを使う。
 * 以前 GitOpsToolbar で「一部だけ抽出して残りはコピペ」した結果、表記と配置が
 * じわじわズレていった前例があるので、最初から 1 か所に置く。
 *
 * アイコンは縦の二重矢印で表す:
 *   折りたたみ = 矢印が中央線に集まる（>|<）
 *   全展開     = 矢印が中央線から離れる（<|>）
 *
 * 展開状態の持ち方はツリーごとに違う（閲覧モードは「開いているフォルダ」、
 * Staging は「畳んでいるフォルダ」）ので、状態には触らず onClick だけ受け取る。
 */
export function TreeExpandButtons({
  onCollapseAll,
  onExpandAll,
  disabled = false,
  /** ツールチップに出すセクション名（例「Unstaged」）。省略時は汎用文言。 */
  label,
}: {
  onCollapseAll: () => void;
  onExpandAll: () => void;
  disabled?: boolean;
  label?: string;
}) {
  const suffix = label ? `（${label}）` : "";
  return (
    <>
      <button
        type="button"
        title={tr("treeExpandButtons.collapseAll", suffix)}
        aria-label={tr("treeExpandButtons.collapseAll", suffix)}
        className="btn btn-square btn-xs btn-ghost opacity-80 hover:opacity-100"
        disabled={disabled}
        onClick={onCollapseAll}
      >
        <svg
          xmlns="http://www.w3.org/2000/svg"
          className="h-3.5 w-3.5"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <line x1="5" y1="12" x2="19" y2="12" />
          {/* 上の矢印は下向き・下の矢印は上向きで中央線に集まる＝折りたたみ。 */}
          <polyline points="8 6 12 10 16 6" />
          <polyline points="8 18 12 14 16 18" />
        </svg>
      </button>
      <button
        type="button"
        title={tr("treeExpandButtons.expandAll", suffix)}
        aria-label={tr("treeExpandButtons.expandAll", suffix)}
        className="btn btn-square btn-xs btn-ghost opacity-80 hover:opacity-100"
        disabled={disabled}
        onClick={onExpandAll}
      >
        <svg
          xmlns="http://www.w3.org/2000/svg"
          className="h-3.5 w-3.5"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <line x1="5" y1="12" x2="19" y2="12" />
          {/* 上の矢印は上向き・下の矢印は下向きで中央線から離れる＝展開。 */}
          <polyline points="8 8 12 4 16 8" />
          <polyline points="8 16 12 20 16 16" />
        </svg>
      </button>
    </>
  );
}
