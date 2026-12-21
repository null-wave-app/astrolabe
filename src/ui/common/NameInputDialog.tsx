import { tr } from "../../lib/i18n";
import { useEffect, useState } from "react";

export interface NameInputDialogProps {
  /** ダイアログタイトル（例: 「ここに新規ブランチ…」）。 */
  title: string;
  /** 入力欄のラベル。 */
  label: string;
  placeholder?: string;
  initialValue?: string;
  confirmLabel?: string;
  /** 送信中は入力・ボタンを無効化する（成功したら呼び出し側が閉じる）。 */
  busy?: boolean;
  onConfirm: (name: string) => void;
  onCancel: () => void;
}

/**
 * 名前を 1 つ入力させる小さなモーダル（ブランチ名 / タグ名の作成用）。
 * `window.prompt` は Tauri の webview 上では不安定なため使わず、この
 * daisyUI モーダルで代替する。Enter で確定、Escape でキャンセル。
 * 空文字（trim 後）は確定できない。
 */
export function NameInputDialog({
  title,
  label,
  placeholder,
  initialValue = "",
  confirmLabel = tr("gitOpsToolbar.create"),
  busy = false,
  onConfirm,
  onCancel,
}: NameInputDialogProps) {
  const [value, setValue] = useState(initialValue);
  const trimmed = value.trim();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel, busy]);

  const submit = () => {
    if (!trimmed || busy) return;
    onConfirm(trimmed);
  };

  return (
    <div className="modal modal-open" role="dialog">
      <div className="modal-box flex w-96 max-w-[92vw] flex-col gap-3">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-semibold">{title}</h3>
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

        <label className="flex flex-col gap-1 text-sm">
          {label}
          <input
            type="text"
            autoFocus
            className="input input-sm input-bordered"
            placeholder={placeholder}
            value={value}
            disabled={busy}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                submit();
              }
            }}
          />
        </label>

        <div className="mt-2 flex justify-end gap-2">
          <button type="button" className="btn btn-sm" disabled={busy} onClick={onCancel}>
            {tr("confirmDialog.cancel")}
          </button>
          <button
            type="button"
            className="btn btn-sm btn-primary"
            disabled={busy || !trimmed}
            onClick={submit}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
      <div className="modal-backdrop" onClick={busy ? undefined : onCancel} />
    </div>
  );
}
