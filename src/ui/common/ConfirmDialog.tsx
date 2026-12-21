import { tr } from "../../lib/i18n";
import { useEffect } from "react";

export interface ConfirmDialogProps {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  /** 破壊的操作向けの赤系スタイル。 */
  danger?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * 破壊的操作（例: reset --hard）向けの汎用確認モーダル。
 * ContextMenu の項目クリックは即座にメニューを閉じてしまうため、危険な操作は
 * ここでいったん止めて明示的な確認を挟む。
 */
export function ConfirmDialog({
  title,
  message,
  confirmLabel = tr("confirmDialog.run"),
  cancelLabel = tr("confirmDialog.cancel"),
  danger = false,
  busy = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel, busy]);

  return (
    <div className="modal modal-open" role="dialog">
      <div className="modal-box flex w-96 max-w-[92vw] flex-col gap-3">
        <h3 className="text-base font-semibold">{title}</h3>
        <p className="max-h-64 overflow-y-auto break-words whitespace-pre-wrap text-sm">{message}</p>
        <div className="mt-2 flex justify-end gap-2">
          <button type="button" className="btn btn-sm" disabled={busy} onClick={onCancel}>
            {cancelLabel}
          </button>
          <button
            type="button"
            className={`btn btn-sm ${danger ? "btn-error" : "btn-primary"}`}
            disabled={busy}
            onClick={onConfirm}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
      <div className="modal-backdrop" onClick={busy ? undefined : onCancel} />
    </div>
  );
}
