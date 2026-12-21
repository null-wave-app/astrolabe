import { tr } from "../../lib/i18n";
import { useEffect } from "react";

import { useAppStore } from "../../store/app";
import { DetailPane } from "./DetailPane";

/**
 * ステージングを大きなモーダルで表示。ユーザー要望で、ステージング単体ではなく
 * DetailPane ごと（＝左にファイルリスト/ステージング、右に Editor）を出して広い作業領域にする。
 * （Editor だけの拡大は DiffModal 側で担当。）
 * DiffModal と同じパターン: 開いている間だけマウントし、Escape / backdrop / ✕ で閉じる。
 */
export function StagingModal() {
  const open = useAppStore((s) => s.stagingModalOpen);
  const setOpen = useAppStore((s) => s.setStagingModalOpen);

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
    <div className="modal modal-open" role="dialog">
      <div className="modal-box flex h-[90vh] max-h-[90vh] w-[95vw] max-w-[95vw] flex-col overflow-hidden p-0">
        <div className="flex shrink-0 items-center justify-between border-b border-base-300 px-2 py-1 text-xs">
          <span className="font-semibold opacity-80">{tr("stagingModal.stagingAndDiff")}</span>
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
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <DetailPane />
        </div>
      </div>
      <div className="modal-backdrop" onClick={() => setOpen(false)} />
    </div>
  );
}
