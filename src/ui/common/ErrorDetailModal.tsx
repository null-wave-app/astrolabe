import { tr } from "../../lib/i18n";
import { useEffect } from "react";

/** raw を表示する上限文字数。巨大 stderr でのレイアウト暴走を防ぐ。 */
const MAX_RAW_LEN = 200_000;

/**
 * raw を安全な表示文字列にする純関数。非文字列は String 化し（JSX に生オブジェクトを
 * 渡して "Objects are not valid as a React child" で落ちるのを防ぐ）、上限超は切る。
 */
export function sanitizeRawText(raw: unknown, maxLen: number = MAX_RAW_LEN): string {
  const text = String(raw ?? "");
  if (text.length > maxLen) {
    return tr("errorDetailModal.truncatedCharactersTotal", text.slice(0, maxLen), text.length);
  }
  return text;
}

/**
 * 生の git stderr（GitError.raw）をスクロール可能な <pre> で見せる最小モーダル。
 * raw は string 型のはずだが、非文字列（構造化オブジェクト等）が来ても JSX に直接
 * 渡すと "Objects are not valid as a React child" で描画例外→webview クラッシュに
 * なりうるため、必ず String 化し、長さも上限で切る（防御的ハードニング）。
 */
export function ErrorDetailModal({
  raw,
  onClose,
}: {
  raw: unknown;
  onClose: () => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const rawText = String(raw ?? "");
  const isPathReport = rawText.includes("対象パス（全");
  // error 206 の対象一覧はユーザーが全件確認するための情報なので省略しない。
  const shown = isPathReport ? rawText : sanitizeRawText(rawText);

  return (
    <div className="modal modal-open top-8" role="dialog" aria-modal="true">
      <div className="modal-box flex max-h-[80vh] w-[46rem] max-w-[92vw] flex-col overflow-hidden p-0">
        <div className="flex shrink-0 items-center justify-between border-b border-base-300 px-3 py-1.5 text-xs">
          <h3 className="text-base font-semibold">
            {isPathReport ? tr("errorDetailModal.targetPathAll") : tr("errorDetailModal.errorDetailsGitStderr")}
          </h3>
          <button
            type="button"
            className="btn btn-circle btn-xs btn-ghost"
            aria-label={tr("browseSpreadsheetView.close")}
            title={tr("errorDetailModal.closeEsc")}
            onClick={onClose}
          >
            ✕
          </button>
        </div>
        <pre className="m-3 min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-all rounded-md bg-base-200 p-3 text-xs">
          {shown}
        </pre>
      </div>
      <div className="modal-backdrop" onClick={onClose} />
    </div>
  );
}
