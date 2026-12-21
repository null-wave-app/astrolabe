import { tr } from "../../lib/i18n";
import { useEffect } from "react";

export interface MergeInProgressDialogProps {
  /** 切り替え先ブランチ名。 */
  branchName: string;
  /** マージ中止→切替が in-flight か。 */
  busy?: boolean;
  onAbortAndSwitch: () => void;
  onCancel: () => void;
}

/**
 * マージ進行中（MERGE_HEAD あり）にブランチ切替を試みて GitError(kind:"mergeInProgress")
 * になった時に開くダイアログ。生の `fatal: cannot switch branch while merging` を出す代わりに
 * 「マージを中止して切替 / 現在のブランチでマージを続ける（切替やめる）」の 2 択を提示する。
 * SwitchConflictDialog と同型の bespoke ローカル実装（共有モーダルは作らない方針）。
 */
export function MergeInProgressDialog({
  branchName,
  busy = false,
  onAbortAndSwitch,
  onCancel,
}: MergeInProgressDialogProps) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel, busy]);

  return (
    <div className="modal modal-open" role="dialog">
      <div className="modal-box flex w-[32rem] max-w-[92vw] flex-col gap-3">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-semibold">{tr("mergeInProgressDialog.mergeIsNotComplete")}</h3>
          <button
            type="button"
            className="btn btn-circle btn-xs btn-ghost"
            aria-label={tr("browseSpreadsheetView.close")}
            title={tr("browseSpreadsheetView.close")}
            disabled={busy}
            onClick={onCancel}
          >
            ✕
          </button>
        </div>

        <p className="text-sm">
          <span className="font-mono">{branchName}</span> {tr("mergeInProgressDialog.isTheTargetBranchTheMerge")}
        </p>
        <p className="text-xs opacity-70">
          {tr("mergeInProgressDialog.abortMergeAndSwitchCancelsThe")}
        </p>

        <div className="mt-2 flex flex-wrap justify-end gap-2">
          <button
            type="button"
            className="btn btn-sm btn-neutral"
            disabled={busy}
            title={tr("mergeInProgressDialog.stopSwitchingAndContinueTheMerge")}
            onClick={onCancel}
          >
            {tr("mergeInProgressDialog.continueMergingOnTheCurrentBranch")}
          </button>
          <button
            type="button"
            className="btn btn-sm btn-error"
            disabled={busy}
            title={tr("mergeInProgressDialog.abortMergeWithGitMergeAbort")}
            onClick={onAbortAndSwitch}
          >
            {busy && <span className="loading loading-spinner loading-xs" />}
            {tr("mergeInProgressDialog.abortMergeAndSwitch")}
          </button>
        </div>
      </div>
      <div className="modal-backdrop" onClick={busy ? undefined : onCancel} />
    </div>
  );
}
