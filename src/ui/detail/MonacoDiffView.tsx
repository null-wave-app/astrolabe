import { tr } from "../../lib/i18n";
import { useAppStore } from "../../store/app";
import type { DiffTarget } from "../diff/diffTarget";
import { DiffSurfaceView } from "../diff/DiffSurfaceView";
import { DiffToolbar } from "../diff/DiffToolbar";

/** detail の右カラム。共通ツールバー + Monaco 差分。拡大ボタンで差分モーダルを開く。 */
export function MonacoDiffView({ target }: { target: DiffTarget | null }) {
  const setDiffModalOpen = useAppStore((s) => s.setDiffModalOpen);

  return (
    <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
      <DiffToolbar title={target?.path}>
        <button
          type="button"
          className="btn btn-xs btn-ghost border border-base-300"
          title={tr("monacoDiffView.enlargeDiffAltM")}
          disabled={!target}
          onClick={() => setDiffModalOpen(true)}
        >
          {tr("monacoDiffView.zoomIn")}
        </button>
      </DiffToolbar>
      <DiffSurfaceView target={target} />
    </div>
  );
}
