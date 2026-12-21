import { tr } from "../../lib/i18n";
import type { FileChange } from "../../domain/types";
import { copyText } from "../../lib/clipboard";
import { joinPath } from "../../lib/path";
import { useContextMenu, type ContextMenuItem } from "../common/ContextMenu";

export interface ConflictRowProps {
  file: FileChange;
  active: boolean;
  /** 複数選択チェックボックスの状態。 */
  checked: boolean;
  onToggleCheck: () => void;
  /** 行クリック（diff プレビュー用の選択。修飾キー判定のため event を渡す）。 */
  onSelect: (e: React.MouseEvent) => void;
  /** ours 側の表示名（実ブランチ名。ボタンラベルに使う。truncate 済みを渡す）。 */
  oursLabel: string;
  /** theirs 側の表示名（truncate 済み）。 */
  theirsLabel: string;
  oursTitle: string;
  theirsTitle: string;
  onOurs: () => void;
  onTheirs: () => void;
  onBoth: () => void;
  /** Monaco で作業ツリーのコンフリクトファイル（マーカー入り）を手編集する。 */
  onEdit?: () => void;
  onHistory?: () => void;
  /** 右クリックメニューの「エクスプローラーで表示」。 */
  onReveal?: () => void;
  /** リポジトリ絶対パス。渡されると「フルパスをコピー」を出す。 */
  repoPath?: string | null;
  /** Workspace のキーボードナビゲーション用エントリ識別子。 */
  workspaceEntry?: string;
  workspaceSelected?: boolean;
  onWorkspaceFocus?: () => void;
  busy?: boolean;
}

/**
 * コンフリクト中ファイルの 1 行。FileRow と同じ密度感だが、per-file の解決
 * アクション（ours / theirs / 両方）と複数選択チェックボックスを持つ。解決の
 * 取り消し（元に戻す）はファイルがリストから消えても押せるよう StagingView 側の
 * グローバル Undo（スタック / Ctrl+Z）に一本化しており、ここには置かない。
 * hover でボタン表示、右クリックで同アクションのメニュー。行本体クリックは
 * diff プレビュー用の選択を維持する（チェックボックスは stopPropagation）。
 */
export function ConflictRow({
  file,
  active,
  checked,
  onToggleCheck,
  onSelect,
  oursLabel,
  theirsLabel,
  oursTitle,
  theirsTitle,
  onOurs,
  onTheirs,
  onBoth,
  onEdit,
  onHistory,
  onReveal,
  repoPath,
  workspaceEntry,
  workspaceSelected,
  onWorkspaceFocus,
  busy,
}: ConflictRowProps) {
  const menu = useContextMenu();

  const stop = (fn?: () => void) => (e: React.MouseEvent) => {
    e.stopPropagation();
    fn?.();
  };

  const menuItems: ContextMenuItem[] = [
    // 上グループ: 解決 / 手編集 / 履歴（git 操作）。
    { label: tr("conflictRow.resolveWithOurs", oursLabel), onClick: onOurs },
    { label: tr("conflictRow.resolveWithTheirs", theirsLabel), onClick: onTheirs },
    { label: tr("conflictRow.resolveBoth"), onClick: onBoth },
    ...(onEdit ? [{ label: tr("conflictRow.editInMonacoResolveManually"), onClick: onEdit }] : []),
    ...(onHistory ? [{ label: tr("browseExplorer.historyForThisFile"), onClick: onHistory }] : []),
    // 下グループ（その他・非 git）: OS 表示 / パスのコピー。
    { label: "", separator: true },
    ...(onReveal ? [{ label: tr("browseExplorer.showInFileExplorer"), onClick: onReveal }] : []),
    { label: tr("browseExplorer.copyPath"), onClick: () => void copyText(file.path) },
    ...(repoPath
      ? [{ label: tr("browseExplorer.copyFullPath"), onClick: () => void copyText(joinPath(repoPath, file.path)) }]
      : []),
  ];

  return (
    <div
      className={`group flex items-center gap-1.5 py-px pr-2 pl-1.5 text-xs leading-5 ${
        active ? "row-selected font-medium" : "hover:bg-base-content/10"
      } ${menu.isOpen ? "row-context-target" : ""} ${workspaceSelected ? "bg-primary/10 ring-1 ring-primary/60" : ""}`}
      onClick={onSelect}
      onContextMenu={(e) => menu.open(e, menuItems)}
      role="button"
      tabIndex={0}
      data-workspace-entry={workspaceEntry}
      data-workspace-selected={workspaceSelected || Boolean(workspaceEntry && active) ? "" : undefined}
      onFocus={onWorkspaceFocus}
      data-workspace-activate={workspaceEntry && !active ? "" : undefined}
      title={file.path}
    >
      {menu.element}
      <input
        type="checkbox"
        className="checkbox checkbox-xs shrink-0"
        checked={checked}
        onClick={(e) => e.stopPropagation()}
        onChange={() => onToggleCheck()}
        title={tr("conflictRow.addToMultiSelection")}
      />
      <span className="w-3 shrink-0 text-center font-mono font-semibold text-warning">!</span>
      <span className="min-w-0 flex-1 truncate">{file.path}</span>
      {/* hover / フォーカス時のみ per-file 解決アクションを出す。display:none 相当（hidden）で
          非ホバー時は幅を占有しない＝パスが常に全幅を使える。ours/theirs は実名を短縮表示。 */}
      <span className="hidden shrink-0 items-center gap-0.5 group-hover:flex focus-within:flex">
        {onEdit && (
          <button
            type="button"
            className="btn btn-xs btn-ghost px-1"
            disabled={busy}
            onClick={stop(onEdit)}
            title={tr("conflictRow.resolveByEditingManuallyInMonaco")}
          >
            {tr("browseViewer.edit")}
          </button>
        )}
        <button
          type="button"
          className="btn btn-xs btn-ghost px-1"
          disabled={busy}
          onClick={stop(onOurs)}
          title={oursTitle}
        >
          {oursLabel}
        </button>
        <button
          type="button"
          className="btn btn-xs btn-ghost px-1"
          disabled={busy}
          onClick={stop(onTheirs)}
          title={theirsTitle}
        >
          {theirsLabel}
        </button>
        <button
          type="button"
          className="btn btn-xs btn-ghost px-1"
          disabled={busy}
          onClick={stop(onBoth)}
          title={tr("conflictRow.keepBothOursThenTheirsAnd")}
        >
          {tr("conflictRow.both")}
        </button>
      </span>
    </div>
  );
}
