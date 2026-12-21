import { isWebBase } from "../../lib/remoteUrl";
import { tr } from "../../lib/i18n";
import { useEffect, useState } from "react";

export interface HostMappingDialogProps {
  /** 登録対象のホスト名（表示専用。例: `git.example.com`）。 */
  host: string;
  /** web ベース URL の初期値（best-guess。例: `https://git.example.com`）。 */
  initialWebBaseUrl: string;
  busy?: boolean;
  /** 確定: 入力された web ベース URL（trim 済み）を渡す。 */
  onConfirm: (webBaseUrl: string) => void;
  onCancel: () => void;
}

/** 先頭の scheme を差し替える（入力欄のパス部分は保つ）。scheme が無ければ丸ごと付け直す。 */
function withScheme(url: string, scheme: "http" | "https"): string {
  const rest = url.replace(/^\s*[a-z][a-z0-9+.-]*:\/\//i, "");
  return `${scheme}://${rest}`;
}

/**
 * 「ブラウザで開く」でホストの web ベース URL 対応が未登録のときに出す小さな登録モーダル。
 * remote から推測したベース URL（scheme 込み）を初期値に入れ、http/https のトグルと自由入力で
 * 調整させる。確定するとマッピングを保存してからブラウザを開く（保存は呼び出し側の責務）。
 * NameInputDialog / ConfirmDialog と同じ daisyUI モーダルの流儀（Enter 確定 / Escape 取消）。
 */
export function HostMappingDialog({
  host,
  initialWebBaseUrl,
  busy = false,
  onConfirm,
  onCancel,
}: HostMappingDialogProps) {
  const [value, setValue] = useState(initialWebBaseUrl);
  const trimmed = value.trim();
  const scheme = /^https:\/\//i.test(trimmed) ? "https" : /^http:\/\//i.test(trimmed) ? "http" : null;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel, busy]);

  const submit = () => {
    if (!isWebBase(trimmed) || busy) return;
    onConfirm(trimmed);
  };

  return (
    <div className="modal modal-open" role="dialog">
      <div className="modal-box flex w-[28rem] max-w-[92vw] flex-col gap-3">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-semibold">{tr("hostMappingDialog.registerBrowserDestination")}</h3>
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

        <p className="text-xs opacity-70">
          {tr("hostMappingDialog.theWebAddressForThisHost")}
        </p>

        <div className="flex items-center gap-2 text-sm">
          <span className="w-16 shrink-0 opacity-70">{tr("hostMappingDialog.host")}</span>
          <span className="truncate font-mono text-xs" title={host}>
            {host}
          </span>
        </div>

        <label className="flex flex-col gap-1 text-sm">
          <div className="flex items-center justify-between">
            <span>{tr("hostMappingDialog.webBasedUrl")}</span>
            {/* scheme トグル: 社内サーバは http のこともあるので http/https を切り替えられる。 */}
            <div className="join">
              <button
                type="button"
                className={`join-item btn btn-xs ${scheme === "https" ? "btn-primary" : "btn-outline"}`}
                disabled={busy}
                onClick={() => setValue((v) => withScheme(v, "https"))}
              >
                https
              </button>
              <button
                type="button"
                className={`join-item btn btn-xs ${scheme === "http" ? "btn-primary" : "btn-outline"}`}
                disabled={busy}
                onClick={() => setValue((v) => withScheme(v, "http"))}
              >
                http
              </button>
            </div>
          </div>
          <input
            type="text"
            autoFocus
            className="input input-sm input-bordered font-mono text-xs"
            placeholder="https://git.example.com"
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
            disabled={busy || !isWebBase(trimmed)}
            onClick={submit}
          >
            {tr("hostMappingDialog.saveAndOpen")}
          </button>
        </div>
      </div>
      <div className="modal-backdrop" onClick={busy ? undefined : onCancel} />
    </div>
  );
}
