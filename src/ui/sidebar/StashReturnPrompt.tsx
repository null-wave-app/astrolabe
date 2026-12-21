import { tr } from "../../lib/i18n";
import { useEffect } from "react";

import type { Stash } from "../../domain/types";

export interface StashReturnPromptProps {
  stash: Stash;
  /** apply/pop が in-flight かどうか。 */
  busy?: boolean;
  onApply: () => void;
  onPop: () => void;
  onDismiss: () => void;
}

/**
 * §17: ブランチ切り替え成功後、切り替え先ブランチに紐づく stash を見つけた時に
 * 出す軽量プロンプト。呼び出し側（RefSidebar）は switch 成功のたびに 1 回だけ
 * workspace.stashes() をチェックしてこれを開くため、表示中にしつこく再表示される
 * ことはない（「あとで」で閉じれば、次に同じブランチへ switch するまで出ない）。
 */
export function StashReturnPrompt({
  stash,
  busy = false,
  onApply,
  onPop,
  onDismiss,
}: StashReturnPromptProps) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onDismiss();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onDismiss, busy]);

  return (
    <div className="modal modal-open" role="dialog">
      <div className="modal-box flex w-[28rem] max-w-[92vw] flex-col gap-3">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-semibold">{tr("stashReturnPrompt.thisBranchHasStashes")}</h3>
          <button
            type="button"
            className="btn btn-circle btn-xs btn-ghost"
            aria-label={tr("browseSpreadsheetView.close")}
            title={tr("browseSpreadsheetView.close")}
            disabled={busy}
            onClick={onDismiss}
          >
            ✕
          </button>
        </div>

        <p className="truncate text-sm" title={stash.message}>
          {`stash@{${stash.index}}: ${stash.message}`}
        </p>
        <p className="text-xs opacity-60">{tr("stashReturnPrompt.applyChanges")}</p>

        <div className="mt-2 flex flex-wrap justify-end gap-2">
          <button type="button" className="btn btn-sm btn-neutral" disabled={busy} onClick={onDismiss}>
            {tr("stashReturnPrompt.later")}
          </button>
          <button
            type="button"
            className="btn btn-sm btn-outline"
            disabled={busy}
            title={tr("stashReturnPrompt.applyThenDeleteTheStashEquivalent")}
            onClick={onPop}
          >
            {tr("refSidebar.applyAndDeletePop")}
          </button>
          <button type="button" className="btn btn-sm btn-primary" disabled={busy} onClick={onApply}>
            {tr("refSidebar.apply")}
          </button>
        </div>
      </div>
      <div className="modal-backdrop" onClick={busy ? undefined : onDismiss} />
    </div>
  );
}
