import { tr } from "../../lib/i18n";
import { useEffect } from "react";

/**
 * git の stderr から「切り替えでぶつかるファイル」の一覧を抽出する純粋関数。
 *
 * git は checkout/switch がローカル変更・未追跡ファイルで阻まれると、
 * ヘッダ行に続けて 1 行 1 ファイル（先頭 TAB もしくはスペース字下げ）でパスを列挙し、
 * 最後にフッタ行（"Please commit..." / "Please move or remove them..." / "Aborting"）を出す。
 * 対応するヘッダ:
 *   - "Your local changes to the following files would be overwritten by checkout:"
 *   - "... would be overwritten by switch:"
 *   - "The following untracked working tree files would be overwritten by checkout:"（未追跡変種）
 *
 * ヘッダとフッタの間の字下げ行だけを取り出し、前後の空白を落として返す。
 * 該当ブロックが無ければ空配列。複数ブロックがあれば連結し、重複は取り除く。
 */
export function parseConflictingFiles(raw: string): string[] {
  if (!raw) return [];
  const files: string[] = [];
  const seen = new Set<string>();
  let collecting = false;
  for (const line of raw.split(/\r?\n/)) {
    if (/would be overwritten by (checkout|switch|merge):/.test(line)) {
      // 新しいブロックのヘッダ。ここから字下げ行の収集を開始する。
      collecting = true;
      continue;
    }
    if (!collecting) continue;
    // 字下げ（TAB もしくはスペース）で始まり、中身がある行だけがファイルパス。
    if (/^[ \t]+\S/.test(line)) {
      const path = line.trim();
      if (path && !seen.has(path)) {
        seen.add(path);
        files.push(path);
      }
    } else {
      // 非字下げ行（フッタや空行）に当たったらこのブロックの収集を終える。
      collecting = false;
    }
  }
  return files;
}

export interface SwitchConflictDialogProps {
  /** 切り替え先ブランチ名（ダイアログの文脈として保持）。 */
  branchName: string;
  /** GitError.message（翻訳済みの平易な文言）。 */
  message: string;
  /** GitError.raw（生の stderr）。あれば折りたたみで表示。 */
  raw?: string;
  /** raw から抽出した「切り替えでぶつかるファイル」の一覧。空なら一覧を出さない。 */
  conflictFiles?: string[];
  /** 再試行 (switchBranch with onConflict) が in-flight かどうか。 */
  busy?: boolean;
  onStash: () => void;
  onKeep: () => void;
  onDiscard: () => void;
  onClose: () => void;
}

/**
 * §17: ブランチ切り替えが GitError(kind: "uncommittedChangesBlockSwitch") で
 * 失敗した時に開くダイアログ。「エラーで終わり」にせず、
 * 退避 (stash) / 保持 (keep) / 破棄 (discard) の 3 択を提示して
 * その場で再試行できるようにする（switchBranch(name, { onConflict }) を呼び直す）。
 *
 * 対象ブランチ名はこのダイアログの props（＝呼び出し側 state）に保持し、
 * 3 択のどれを選んでも同じ branchName へ渡す。
 */
export function SwitchConflictDialog({
  branchName,
  message,
  raw,
  conflictFiles = [],
  busy = false,
  onStash,
  onKeep,
  onDiscard,
  onClose,
}: SwitchConflictDialogProps) {
  // Escape で閉じる（処理中は誤操作防止のため無効）。
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, busy]);

  return (
    <div className="modal modal-open" role="dialog">
      <div className="modal-box flex w-[32rem] max-w-[92vw] flex-col gap-3">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-semibold">{tr("rawFileEditorCard.unsavedChanges")}</h3>
          <button
            type="button"
            className="btn btn-circle btn-xs btn-ghost"
            aria-label={tr("browseSpreadsheetView.close")}
            title={tr("browseSpreadsheetView.close")}
            disabled={busy}
            onClick={onClose}
          >
            ✕
          </button>
        </div>

        <p className="text-sm">{message}</p>
        <p className="text-xs opacity-60">
          {tr("switchConflictDialog.switchTo")} <span className="font-mono">{branchName}</span>
        </p>

        {conflictFiles.length > 0 && (
          <div className="flex flex-col gap-1">
            <div className="text-xs font-semibold opacity-80">
              {tr("switchConflictDialog.filesThatWouldConflictWhenSwitching")}{conflictFiles.length})
            </div>
            <ul className="max-h-32 overflow-auto rounded-md bg-base-200 p-2 font-mono text-xs">
              {conflictFiles.map((f) => (
                <li key={f} className="truncate leading-5" title={f}>
                  {f}
                </li>
              ))}
            </ul>
          </div>
        )}

        {raw && (
          <details className="text-xs opacity-70">
            <summary className="cursor-pointer select-none">{tr("switchConflictDialog.detailsGitStderr")}</summary>
            <pre className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap rounded-md bg-base-200 p-2">
              {raw}
            </pre>
          </details>
        )}

        <div className="mt-2 flex flex-wrap justify-end gap-2">
          <button
            type="button"
            className="btn btn-sm btn-primary"
            disabled={busy}
            title={tr("switchConflictDialog.stashCurrentChangesIncludingUntrackedFiles")}
            onClick={onStash}
          >
            {tr("switchConflictDialog.stashAndSwitch")}
          </button>
          <button
            type="button"
            className="btn btn-sm btn-neutral"
            disabled={busy}
            title={tr("switchConflictDialog.switchWhileKeepingChangesInThe")}
            onClick={onKeep}
          >
            {tr("switchConflictDialog.switchAndKeepChanges")}
          </button>
          <button
            type="button"
            className="btn btn-sm btn-error"
            disabled={busy}
            title={tr("switchConflictDialog.discardCurrentChangesAndSwitchCannot")}
            onClick={onDiscard}
          >
            {tr("switchConflictDialog.discardAndSwitch")}
          </button>
        </div>

        {/* stash の挙動を明示: 追跡中の変更だけでなく未追跡（新規）ファイルもまとめて退避する。 */}
        <p className="text-right text-xs opacity-60">
          {tr("switchConflictDialog.stashAndSwitchIncludesAllChanges")}
        </p>
      </div>
      <div className="modal-backdrop" onClick={busy ? undefined : onClose} />
    </div>
  );
}
