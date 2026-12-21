import { tr } from "../../lib/i18n";
import { useEffect } from "react";

import { useAppStore } from "../../store/app";
import { DiffSurfaceView } from "./DiffSurfaceView";
import { BrowseViewer } from "../browse/BrowseViewer";
import { DiffToolbar } from "./DiffToolbar";
import { useActiveDiffTarget } from "./useActiveDiffTarget";

/**
 * 差分を大きなモーダルで表示（side-by-side に必要な横幅を確保）。
 * 開いている間だけ DiffSurfaceView をマウント（＝独立した MonacoDiffSurface を
 * 開時に生成・閉時に破棄）。Alt+M でのトグルは App のグローバルハンドラが担当。
 */
export function DiffModal() {
  const open = useAppStore((s) => s.diffModalOpen);
  const setOpen = useAppStore((s) => s.setDiffModalOpen);
  const browseMode = useAppStore((s) => s.browseMode);
  const browsePath = useAppStore((s) => s.browseSelectedPath);
  const { target } = useActiveDiffTarget();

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

  const closeButton = (
    <button
      type="button"
      className="btn btn-circle btn-xs btn-neutral"
      aria-label={tr("browseSpreadsheetView.close")}
      title={tr("diffModal.closeEscAltM")}
      onClick={() => setOpen(false)}
    >
      ✕
    </button>
  );

  return (
    <div className="modal modal-open items-start" role="dialog">
      {/* 上寄せ(items-start)＋mt-[2.5rem]：タイトルバーの下と下端に約0.5rem ずつの細い余白。 */}
      <div className="modal-box flex mt-[2.5rem] h-[calc(100vh-3rem)] max-h-[calc(100vh-3rem)] w-[95vw] max-w-[95vw] flex-col overflow-hidden p-0">
        {browseMode ? (
          <div className="flex justify-end border-b border-base-300 px-2 py-1">{closeButton}</div>
        ) : (
          <DiffToolbar title={target?.path}>{closeButton}</DiffToolbar>
        )}
        {browseMode ? (
          <BrowseViewer path={browsePath} />
        ) : target ? (
          <DiffSurfaceView target={target} />
        ) : (
          <div className="flex flex-1 items-center justify-center text-sm opacity-60">
            {tr("diffModal.thereAreNoDiffsToDisplay")}
          </div>
        )}
      </div>
      <div className="modal-backdrop" onClick={() => setOpen(false)} />
    </div>
  );
}
