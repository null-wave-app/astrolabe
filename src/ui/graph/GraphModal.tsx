import { tr } from "../../lib/i18n";
import { useEffect } from "react";

import { useAppStore } from "../../store/app";
import { CommitGraphPanel } from "./CommitGraphPanel";

/**
 * コミットグラフを大きなモーダルで表示（多レーン・多列を見渡しやすくする）。
 * DiffModal と同じパターン: 開いている間だけマウントし、Escape / backdrop / ✕ で閉じる。
 * CommitGraphPanel はストア・クエリを直接参照する自己完結コンポーネントなので、
 * ドッキング表示とは独立した 2 つ目のインスタンスとしてそのままモーダル内に描画できる
 * （初回描画の計測はコールバック ref 化済みで、2 個目のインスタンスでも正しく計測される）。
 * 列幅・ガター幅は localStorage 経由で共有されるため、モーダルとペインで揃う。
 */
export function GraphModal() {
  const open = useAppStore((s) => s.graphModalOpen);
  const setOpen = useAppStore((s) => s.setGraphModalOpen);

  // Escape で閉じる（モーダル表示中のみ）。
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, setOpen]);

  if (!open) return null;

  return (
    <div className="modal modal-open items-start" role="dialog">
      {/* 上寄せ(items-start)＋mt-[2.5rem]：前面(z-[1000])の 2rem タイトルバーの下に約0.5rem、
          下端にも約0.5rem の細い余白（被り防止＋下が広すぎない）。 */}
      <div className="modal-box flex mt-[2.5rem] h-[calc(100vh-3rem)] max-h-[calc(100vh-3rem)] w-[95vw] max-w-[95vw] flex-col overflow-hidden p-0">
        <div className="flex shrink-0 items-center justify-between border-b border-base-300 px-2 py-1 text-xs">
          <span className="font-semibold opacity-80">{tr("graphModal.commitGraph")}</span>
          <button
            type="button"
            className="btn btn-circle btn-xs btn-neutral"
            aria-label={tr("browseSpreadsheetView.close")}
            title={tr("errorDetailModal.closeEsc")}
            onClick={() => setOpen(false)}
          >
            ✕
          </button>
        </div>
        <CommitGraphPanel />
      </div>
      <div className="modal-backdrop" onClick={() => setOpen(false)} />
    </div>
  );
}
