import { useCallback, useRef } from "react";

/**
 * ドラッグでの列リサイズ用 pointerdown ハンドラを作る小さなフック。
 * commitColumns.ts の永続化ヘルパと組み合わせて使う想定:
 *   - onChange: ドラッグ中、毎フレーム呼ばれる（表示だけ更新。まだ永続化しない）。
 *   - onCommit: pointerup 時に一度だけ呼ばれる（ここで呼び出し側が localStorage に書く）。
 * どちらも「今のプレビュー幅」を渡す。window に pointermove/pointerup を張るので、
 * ハンドル自体からポインタが外れてもドラッグが継続する（要素外ドラッグ対応）。
 */
export function useColumnResize(
  getWidth: () => number,
  onChange: (width: number) => void,
  onCommit: (width: number) => void,
  min: number,
  max: number,
): (e: React.PointerEvent) => void {
  const dragRef = useRef({ startX: 0, startWidth: 0 });

  return useCallback(
    (e: React.PointerEvent) => {
      // ドラッグ自体は行のクリック選択やコンテキストメニューに伝播させない。
      e.preventDefault();
      e.stopPropagation();
      dragRef.current = { startX: e.clientX, startWidth: getWidth() };

      const clampWidth = (n: number) => Math.min(max, Math.max(min, n));
      const compute = (clientX: number) =>
        clampWidth(dragRef.current.startWidth + (clientX - dragRef.current.startX));

      const onMove = (ev: PointerEvent) => onChange(compute(ev.clientX));
      const onUp = (ev: PointerEvent) => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        onCommit(compute(ev.clientX));
      };

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    },
    [getWidth, onChange, onCommit, min, max],
  );
}
