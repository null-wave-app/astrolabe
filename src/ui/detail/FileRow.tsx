import { tr } from "../../lib/i18n";
import type { FileChange } from "../../domain/types";
import { copyText } from "../../lib/clipboard";
import { joinPath } from "../../lib/path";
import { openWithMenuItems } from "../common/openWithActions";
import { useContextMenu, type ContextMenuItem } from "../common/ContextMenu";
import { FileStatusIcon } from "../common/FileStatusIcon";

export interface FileRowProps {
  file: FileChange;
  /** どちら側の状態を表示するか（staged 側 or unstaged 側）。バッジ文字の決定に使う。 */
  side: "staged" | "unstaged";
  active: boolean;
  /** クリック（修飾キーで複数選択判定するため event を渡す）。 */
  onSelect: (e: React.MouseEvent) => void;
  /** hover で出るアクション。渡された分だけ表示する。 */
  onStage?: () => void;
  onUnstage?: () => void;
  onDiscard?: () => void;
  onDelete?: () => void;
  /** 右クリックメニューの「編集」（unstaged ファイルのみ・単一選択時）。 */
  onEdit?: () => void;
  /** 右クリックメニューの「このファイルの履歴」。渡されれば単一選択時のみ表示。 */
  onHistory?: () => void;
  /** 右クリックメニューの「エクスプローラーで表示」。単一選択時のみ表示。 */
  onReveal?: () => void;
  /** 右クリックメニュー「プログラムで開く」。app=null で OS 既定、app=exe パスで指定アプリ起動。
   *  ディスク上に実在するファイル（＝削除済みでない）・単一選択時のみ表示する。 */
  onOpenWith?: (app: string | null) => void;
  /** 「プログラムで開く」→「アプリを追加…」。登録 UI（アプリの実行ファイル選択）を開く。 */
  onAddOpenWithApp?: () => void;
  /** リポジトリの絶対パス。渡されると「フルパスをコピー」を出す（相対の「パスをコピー」は常に出す）。 */
  repoPath?: string | null;
  /** このアクションが対象とするパス数（複数選択時 >1）。メニュー表示に使う。 */
  batchCount?: number;
  /** Tree 表示時の階層（0 起点）。未指定＝フラット表示。インデント計算に使う。 */
  indent?: number;
  /** Tree 表示時に見せる名前（basename）。未指定＝フルパス。title は常にフルパス。 */
  displayName?: string;
  /** Workspace のキーボードナビゲーション用エントリ識別子。 */
  workspaceEntry?: string;
  workspaceSelected?: boolean;
  onWorkspaceFocus?: () => void;
  busy?: boolean;
}

/**
 * 密なファイル行（VS Code SCM / SourceTree 風）。行の縦パディングを最小化し、
 * per-file アクションは通常隠して hover 時のみ表示（行高を膨らませない）。
 */
export function FileRow({
  file,
  side,
  active,
  onSelect,
  onStage,
  onUnstage,
  onDiscard,
  onDelete,
  onEdit,
  onHistory,
  onReveal,
  onOpenWith,
  onAddOpenWithApp,
  repoPath,
  batchCount,
  indent,
  displayName,
  workspaceEntry,
  workspaceSelected,
  onWorkspaceFocus,
  busy,
}: FileRowProps) {
  const type =
    side === "staged"
      ? file.staged ?? file.unstaged ?? "modified"
      : file.unstaged ?? file.staged ?? "modified";
  const untracked = file.unstaged === "untracked";

  const menu = useContextMenu();

  const stop = (fn?: () => void) => (e: React.MouseEvent) => {
    e.stopPropagation();
    fn?.();
  };

  // 複数選択時は件数を添える。
  const n = batchCount && batchCount > 1 ? tr("commitFilesView.items", batchCount) : "";
  // 編集・履歴・エクスプローラー表示は単一ファイル向けなので、複数選択中（batchCount > 1）は出さない。
  const single = !batchCount || batchCount <= 1;
  const canEdit = Boolean(onEdit) && single;
  const canHistory = Boolean(onHistory) && single;
  const canReveal = Boolean(onReveal) && single;
  // 「プログラムで開く」はディスク上に実在するファイルのみ対象。作業ツリー側で削除された
  // ファイル（unstaged==="deleted"）や、index 削除だけで作業ツリーにも無いファイルは対象外。
  // unstaged 側の状態を優先して最終的なディスク状態を判定する。
  const diskState = file.unstaged ?? file.staged;
  const onDisk = diskState !== "deleted";
  const canOpenWith = Boolean(onOpenWith) && single && onDisk;

  // メニュー項目は右クリック時に組み立てる（登録アプリ一覧を毎回 localStorage から
  // 読み直して最新化するため。render 時に固定すると設定変更が次の右クリックに反映されない）。
  const buildMenuItems = (): ContextMenuItem[] => {
    // 上グループ: git 操作（ステージ/アンステージ/破棄/削除/編集/履歴）。
    const gitItems: ContextMenuItem[] = [
      ...(onStage ? [{ label: tr("fileRow.stage", n), onClick: onStage }] : []),
      ...(onUnstage ? [{ label: tr("fileRow.unstage", n), onClick: onUnstage }] : []),
      ...(onDiscard && !untracked
        ? [{ label: tr("fileRow.discard", n), onClick: onDiscard, danger: true }]
        : []),
      ...(onDelete && untracked
        ? [{ label: tr("fileRow.delete", n), onClick: onDelete, danger: true }]
        : []),
      ...(canEdit ? [{ label: tr("browseViewer.edit"), onClick: onEdit as () => void }] : []),
      ...(canHistory ? [{ label: tr("browseExplorer.historyForThisFile"), onClick: onHistory as () => void }] : []),
    ];
    // 「プログラムで開く」サブメニュー: 既定アプリ + 登録済みアプリ + 「アプリを追加…」。
    const openWithItem: ContextMenuItem[] = canOpenWith
      ? [
          {
            label: tr("browseExplorer.openWithProgram"),
            children: openWithMenuItems((app) => onOpenWith?.(app), onAddOpenWithApp),
          },
        ]
      : [];
    // 下グループ（その他・非 git）: プログラムで開く / OS 表示 / パスのコピー。単一選択時のみ。
    const otherItems: ContextMenuItem[] = single
      ? [
          ...openWithItem,
          ...(canReveal ? [{ label: tr("browseExplorer.showInFileExplorer"), onClick: onReveal as () => void }] : []),
          { label: tr("browseExplorer.copyPath"), onClick: () => void copyText(file.path) },
          ...(repoPath
            ? [{ label: tr("browseExplorer.copyFullPath"), onClick: () => void copyText(joinPath(repoPath, file.path)) }]
            : []),
        ]
      : [];
    return [
      ...gitItems,
      ...(gitItems.length > 0 && otherItems.length > 0 ? [{ label: "", separator: true }] : []),
      ...otherItems,
    ];
  };

  // Tree 表示（indent 指定あり）は basename だけを見せ、階層ぶん左パディングを付ける。
  const tree = indent !== undefined;
  const fullLabel = file.origPath ? `${file.origPath} → ${file.path}` : file.path;
  const label = displayName ?? fullLabel;

  return (
    <div
      className={`group flex items-center gap-1.5 py-px pr-2 text-xs leading-5 ${
        tree ? "" : "pl-1.5"
      } ${active ? "row-selected font-medium" : "hover:bg-base-content/10"} ${
        menu.isOpen ? "row-context-target" : ""
      } ${workspaceSelected ? "bg-primary/10 ring-1 ring-primary/60" : ""}`}
      style={tree ? { paddingLeft: `${indent * 0.75 + 0.375}rem` } : undefined}
      onClick={onSelect}
      onContextMenu={(e) => {
        const items = buildMenuItems();
        if (items.length > 0) menu.open(e, items);
      }}
      role="button"
      tabIndex={0}
      data-workspace-entry={workspaceEntry}
      data-workspace-selected={workspaceSelected || Boolean(workspaceEntry && active) ? "" : undefined}
      onFocus={onWorkspaceFocus}
      data-workspace-activate={workspaceEntry && !active ? "" : undefined}
      title={fullLabel}
    >
      {menu.element}
      <FileStatusIcon status={type} />
      <span className="flex-1 truncate">{label}</span>
      {/* インラインの hover ボタンは非破壊の stage(+)/unstage(−) のみ。
          破棄/削除は誤爆防止のため右クリックメニュー専用（menuItems に含む）。 */}
      <span className="flex shrink-0 items-center gap-0.5 opacity-0 group-hover:opacity-100">
        {onStage && (
          <button
            type="button"
            className="btn btn-xs btn-ghost px-1"
            disabled={busy}
            onClick={stop(onStage)}
            title="stage"
          >
            +
          </button>
        )}
        {onUnstage && (
          <button
            type="button"
            className="btn btn-xs btn-ghost px-1"
            disabled={busy}
            onClick={stop(onUnstage)}
            title="unstage"
          >
            −
          </button>
        )}
      </span>
    </div>
  );
}
