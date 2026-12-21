import { tr } from "../../lib/i18n";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { open as openDialog } from "@tauri-apps/plugin-dialog";

import { workspace } from "../../services";
import type { Branch, FileChange, Stash, Tag, WorktreeEntry } from "../../domain/types";
import { isGitError } from "../../domain/errors";
import { useAppStore, type CenterView } from "../../store/app";
import { useWorkspaceKind } from "../../lib/workspaceKind";
import { focusWorkspacePage } from "../hooks/useWorkspaceFocus";
import { useGitErrorHandler } from "../hooks/useGitError";
import { useOpenRepo } from "../hooks/useOpenRepo";
import { useTerm } from "../hooks/useTerm";
import { invalidateRepoQueries, useBranchesQuery, useStatusQuery } from "../hooks/queries";
import { refQueryKeys, useStashesQuery, useTagsQuery, useWorktreesQuery } from "../hooks/refQueries";
import { shortId } from "../../lib/commit";
import { copyText } from "../../lib/clipboard";
import { basename, joinPath, samePath } from "../../lib/path";
import { SidebarSection } from "./SidebarSection";
import { BranchTree } from "./BranchTree";
import { SwitchConflictDialog, parseConflictingFiles } from "./SwitchConflictDialog";
import { MergeInProgressDialog } from "./MergeInProgressDialog";
import { StashReturnPrompt } from "./StashReturnPrompt";
import { StashCreateModal, type StashCreateSubmitArgs } from "./StashCreateModal";
import { useContextMenu, type ContextMenuItem } from "../common/ContextMenu";
import { NameInputDialog } from "../common/NameInputDialog";
import { FileSearchButton, FullTextSearchButton } from "../common/WorkspaceSearchButtons";

/** Tags セクションの 1 行。右クリックで checkout/コピー/削除メニューを開く。 */
function TagRow({
  tag,
  onContextMenu,
}: {
  tag: Tag;
  onContextMenu: (e: React.MouseEvent) => void;
}) {
  return (
    <div
      className="flex items-center gap-1.5 py-px pr-2 pl-1.5 text-xs leading-5 hover:bg-base-content/10"
      title={tag.message ? `${tag.name}\n${tag.message}` : tag.name}
      onContextMenu={onContextMenu}
    >
      <span className="w-3 shrink-0 text-center text-[0.65rem] opacity-60">🏷</span>
      <span className="flex-1 truncate">{tag.name}</span>
      <span className="shrink-0 font-mono text-[0.65rem] opacity-60">{shortId(tag.target)}</span>
    </div>
  );
}

/** Stashes セクションの 1 行。右クリックで apply/pop/drop/コピーメニューを開く。 */
function StashRow({
  stash,
  onContextMenu,
}: {
  stash: Stash;
  onContextMenu: (e: React.MouseEvent) => void;
}) {
  return (
    <div
      className="flex items-center gap-1.5 py-px pr-2 pl-1.5 text-xs leading-5 hover:bg-base-content/10"
      title={`stash@{${stash.index}}: ${stash.message}${stash.branch ? ` (${stash.branch})` : ""}`}
      onContextMenu={onContextMenu}
    >
      <span className="shrink-0 font-mono text-[0.65rem] opacity-60">{`stash@{${stash.index}}`}</span>
      <span className="flex-1 truncate">{stash.message}</span>
      {stash.branch && <span className="shrink-0 truncate text-[0.65rem] opacity-60">{stash.branch}</span>}
    </div>
  );
}

/**
 * Worktrees セクションの 1 行。フォルダ名（太字）＋ブランチ名（detached/bare は代替表示）。
 * 現在開いているリポジトリ自身（isCurrent）は「現在」バッジを出し、クリック不可。
 * それ以外はクリックでその worktree の path を開く（既存の openRepo アクションを再利用）。
 */
function WorktreeRow({
  worktree,
  activeRepoPath,
  onOpen,
  onContextMenu,
}: {
  worktree: WorktreeEntry;
  /** 今アクティブなリポジトリ（store の repoPath）。 */
  activeRepoPath: string | null;
  onOpen: (path: string) => void;
  onContextMenu: (event: React.MouseEvent) => void;
}) {
  // 「現在」判定はフロント側でも取り直す。バックエンドの is_current は AppState の
  // アクティブリポジトリ基準で算出されるが、タブ切替時は応答性のため store の
  // repoPath を同期先行させるため、切替直後に自分自身が「現在」と見なされず
  // クリック可能になり、同じリポジトリのタブが二重に開くことがあった。
  const isCurrent = worktree.isCurrent || samePath(worktree.path, activeRepoPath);
  const name = basename(worktree.path) || worktree.path;
  // ブランチ名 → detached は短縮 sha → bare は "(bare)" の順にフォールバックした副次ラベル。
  const sub = worktree.branch
    ? worktree.branch
    : worktree.isBare
      ? "(bare)"
      : worktree.head
        ? `(detached ${shortId(worktree.head)})`
        : "(detached)";
  const title = `${worktree.path}${worktree.isLocked ? " 🔒" : ""}`;

  const rowClass =
    "flex items-center gap-1.5 py-px pr-2 pl-1.5 text-xs leading-5" +
    (isCurrent ? "" : " cursor-pointer hover:bg-base-content/10");

  return (
    <div
      className={rowClass}
      title={title}
      onClick={isCurrent ? undefined : () => onOpen(worktree.path)}
      onContextMenu={onContextMenu}
    >
      <span className="w-3 shrink-0 text-center text-[0.65rem] opacity-60">📁</span>
      <span className="shrink-0 truncate font-bold">{name}</span>
      <span className="flex-1 truncate text-[0.65rem] opacity-60">{sub}</span>
      {worktree.isLocked && <span className="shrink-0 text-[0.65rem] opacity-60">🔒</span>}
      {isCurrent && <span className="badge badge-xs badge-neutral shrink-0">{tr("refSidebar.current")}</span>}
    </div>
  );
}

/** 親リポジトリに submodule として登録されていない入れ子 Git リポジトリ。
 * Staging で通常ファイルのように見せず、開く対象としてだけサイドバーに置く。 */
function UnregisteredRepositoryRow({
  change,
  repoPath,
  onOpen,
}: {
  change: FileChange;
  repoPath: string;
  onOpen: (path: string) => void;
}) {
  const fullPath = joinPath(repoPath, change.path);
  return (
    <button
      type="button"
      className="flex w-full items-center gap-1.5 py-px pr-2 pl-1.5 text-left text-xs leading-5 hover:bg-base-content/10"
      title={tr("refSidebar.openUnregisteredNestedGitRepository", change.path)}
      onClick={() => onOpen(fullPath)}
    >
      <span className="w-3 shrink-0 text-center text-[0.65rem] opacity-60">◈</span>
      <span className="min-w-0 flex-1 truncate">{change.path}</span>
      <span className="badge badge-xs badge-warning shrink-0">{tr("sshSettingsTab.unregistered")}</span>
    </button>
  );
}

/**
 * 破壊的操作（タグ削除・stash drop）用の軽量確認ダイアログ。
 * 共有の ConfirmDialog コンポーネントは現状存在せず、他エージェントと衝突しうる
 * 新規共有ファイルは作らない方針のため、StashReturnPrompt と同じ modal スタイルで
 * ここにローカル定義する。
 */
function ConfirmDialog({
  title,
  message,
  confirmLabel,
  busy = false,
  onConfirm,
  onCancel,
}: {
  title: string;
  message: string;
  confirmLabel: string;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel, busy]);

  return (
    <div className="modal modal-open" role="dialog">
      <div className="modal-box flex w-[26rem] max-w-[92vw] flex-col gap-3">
        <h3 className="text-base font-semibold">{title}</h3>
        <p className="text-sm opacity-80">{message}</p>
        <div className="mt-2 flex justify-end gap-2">
          <button type="button" className="btn btn-sm btn-neutral" disabled={busy} onClick={onCancel}>
            {tr("confirmDialog.cancel")}
          </button>
          <button type="button" className="btn btn-sm btn-error" disabled={busy} onClick={onConfirm}>
            {confirmLabel}
          </button>
        </div>
      </div>
      <div className="modal-backdrop" onClick={busy ? undefined : onCancel} />
    </div>
  );
}

/**
 * リモート追跡ブランチ名 → 作成すべきローカルブランチ名。先頭のパスセグメント
 * （リモート名）を落とす。例: "origin/feature/ver_2" → "feature/ver_2"。
 * "/" を含まない（想定外）場合は元の名前をそのまま返す。
 * `git switch <shortname>` は同名のリモート追跡ブランチを DWIM で作成/追跡する。
 */
export function localTrackingName(name: string): string {
  if (!name.includes("/")) return name;
  return name.split("/").slice(1).join("/");
}

/**
 * worktree 作成時に折りたたみで提示する既定のサブフォルダ名。
 * 例: repoPath=".../myrepo", branch="feature/foo" → "myrepo-foo"。
 * ブランチ名がパス区切りを含む場合（"feature/foo" 等）は末尾セグメントのみを使う
 * （フォルダ名にネストした "/" が入り込まないようにするため）。
 * リモートブランチの場合は呼び出し側で localTrackingName 済みの名前を渡すこと。
 */
export function suggestWorktreeFolderName(repoPath: string | null | undefined, branch: string): string {
  const repoName = basename(repoPath) || "repo";
  const slashIdx = branch.lastIndexOf("/");
  const leaf = slashIdx === -1 ? branch : branch.slice(slashIdx + 1);
  return `${repoName}-${leaf}`;
}

/**
 * worktree 作成の確認モーダル（bespoke ローカル、NameInputDialog / ConfirmDialog と同じ作法）。
 * 右クリック → 即フォルダ選択だと「親フォルダを選ぶのか、worktree にする既存フォルダを
 * 選ぶのか」が分かりにくいため、説明文＋親フォルダ選択＋フォルダ名入力＋フルパスプレビューを
 * 挟んで意図を明確にする。作成先は「新規に作られるフォルダ」であることを明記する。
 */
function WorktreeCreateModal({
  branch,
  repoPath,
  busy = false,
  onConfirm,
  onCancel,
}: {
  branch: string;
  repoPath: string | null;
  busy?: boolean;
  /** 作成先フルパス（親フォルダ + フォルダ名）を渡す。 */
  onConfirm: (fullPath: string) => void;
  onCancel: () => void;
}) {
  const [parentDir, setParentDir] = useState("");
  const [folderName, setFolderName] = useState(() => suggestWorktreeFolderName(repoPath, branch));
  const trimmedName = folderName.trim();
  // 親フォルダとフォルダ名が揃ったときだけ作成先フルパスを算出する（プレビュー兼送信値）。
  const fullPath = parentDir && trimmedName ? joinPath(parentDir, trimmedName) : "";

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel, busy]);

  const pickParentFolder = async () => {
    const selected = await openDialog({ directory: true });
    if (typeof selected === "string") setParentDir(selected);
  };

  const submit = () => {
    if (!fullPath || busy) return;
    onConfirm(fullPath);
  };

  return (
    <div className="modal modal-open" role="dialog">
      <div className="modal-box flex w-[32rem] max-w-[92vw] flex-col gap-3">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-semibold">{tr("refSidebar.createWorktree")}</h3>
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

        {/* 説明文: worktree が何であるか、何が起きるかを Git を知らない人にも分かる言葉で。 */}
        <p className="text-sm leading-relaxed opacity-80">
          {tr("refSidebar.worktreeCreateANewIndependentWorking")}
          <span className="font-semibold">{tr("refSidebar.aNewFolderWillBeCreated")}</span>{tr("refSidebar.there")}{" "}
          <span className="font-mono">{branch}</span>{" "}
          {tr("refSidebar.willBeCheckedOutTheOriginal")}
        </p>

        <div className="flex flex-col gap-1 text-sm">
          <span className="opacity-70">{tr("refSidebar.targetBranch")}</span>
          <span className="rounded bg-base-200 px-2 py-1 font-mono text-xs">{branch}</span>
        </div>

        <div className="flex flex-col gap-1 text-sm">
          <span className="opacity-70">{tr("refSidebar.destination")}</span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              className="btn btn-sm btn-neutral shrink-0"
              disabled={busy}
              onClick={() => void pickParentFolder()}
            >
              {tr("refSidebar.chooseParentFolder")}
            </button>
            <span className="min-w-0 flex-1 truncate text-xs opacity-70" title={parentDir}>
              {parentDir || tr("refSidebar.noneSelected")}
            </span>
          </div>
          <label className="mt-1 flex flex-col gap-1">
            <span className="opacity-70">{tr("refSidebar.folderNameWillBeCreated")}</span>
            <input
              type="text"
              className="input input-sm input-bordered font-mono"
              value={folderName}
              disabled={busy}
              onChange={(e) => setFolderName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  submit();
                }
              }}
            />
          </label>
        </div>

        {/* フルパスのプレビュー: 「新規作成される場所」であることを明示。 */}
        <div className="rounded bg-base-200 px-3 py-2 text-xs">
          {fullPath ? (
            <>
              <span className="opacity-70">{tr("refSidebar.createANewFolderHere")} </span>
              <span className="font-mono break-all">{fullPath}</span>
            </>
          ) : (
            <span className="opacity-60">{tr("refSidebar.chooseAParentFolderAndEnter")}</span>
          )}
        </div>

        <div className="mt-1 flex justify-end gap-2">
          <button type="button" className="btn btn-sm" disabled={busy} onClick={onCancel}>
            {tr("confirmDialog.cancel")}
          </button>
          <button
            type="button"
            className="btn btn-sm btn-primary"
            disabled={busy || !fullPath}
            onClick={submit}
          >
            {busy && <span className="loading loading-spinner loading-xs" />}
            {tr("gitOpsToolbar.create")}
          </button>
        </div>
      </div>
      <div className="modal-backdrop" onClick={busy ? undefined : onCancel} />
    </div>
  );
}

/** Workspace トグルのアイコン共通属性（Feather 系 inline SVG。他のサイドバーボタンと同じ作法）。 */
const WORKSPACE_ICON_PROPS: React.SVGProps<SVGSVGElement> = {
  xmlns: "http://www.w3.org/2000/svg",
  className: "h-3.5 w-3.5 shrink-0",
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 2,
  strokeLinecap: "round",
  strokeLinejoin: "round",
  "aria-hidden": true,
};

export type WorkspaceIconKind = "changes" | "history" | "files" | "terminal";

/**
 * Workspace 表示切替のアイコン。絵文字だと OS/フォントで見た目が変わるうえ、
 * 他のサイドバーボタン（Feather 系 SVG）と並べたときに浮くので SVG に統一する。
 */
function WorkspaceIcon({ kind }: { kind: WorkspaceIconKind }) {
  if (kind === "history") {
    // git-branch: 縦線＋ノード2つ＋分岐カーブ。コミットグラフ（＝この画面の中身）の
    // 見た目に一番近い形。
    return (
      <svg {...WORKSPACE_ICON_PROPS}>
        <line x1="6" y1="3" x2="6" y2="15" />
        <circle cx="18" cy="6" r="3" />
        <circle cx="6" cy="18" r="3" />
        <path d="M18 9a9 9 0 0 1-9 9" />
      </svg>
    );
  }
  if (kind === "files") {
    // folder
    return (
      <svg {...WORKSPACE_ICON_PROPS}>
        <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
      </svg>
    );
  }
  if (kind === "terminal") {
    return (
      <svg {...WORKSPACE_ICON_PROPS}>
        <polyline points="4 17 10 11 4 5" />
        <line x1="12" y1="19" x2="20" y2="19" />
      </svg>
    );
  }
  // changes: 鉛筆（edit-3）。「変更を書く/選ぶ」画面。
  return (
    <svg {...WORKSPACE_ICON_PROPS}>
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5z" />
    </svg>
  );
}

// 「Tree」は廃止（グラフ最大化ボタンで代替）。変更 / 履歴 のみ。
// ラベルは用語エンジン（view.*）で「やさしい/Git用語/カスタム」を切り替えるため、
// ここには termId とアイコン種別だけ持たせる（文言のハードコードを避ける）。
const CENTER_VIEW_OPTIONS: {
  value: Exclude<CenterView, "tree">;
  termId: string;
  icon: WorkspaceIconKind;
}[] = [
  { value: "commit", termId: "view.changes", icon: "changes" },
  { value: "both", termId: "view.history", icon: "history" },
];

/**
 * Stashes 専用の折りたたみセクション。BranchesSection と同様、共有 SidebarSection
 * ではヘッダ内部にボタンを差し込めないため、「Stash」ボタン付きのヘッダをここに
 * ローカル複製している。
 */
function StashesSection({
  count,
  onOpenStashCreate,
  onClearStashes,
  disabled = false,
  children,
}: {
  count: number;
  onOpenStashCreate: () => void;
  /** 退避リストを全消去する（破壊的なので呼び出し側で確認ダイアログを出す）。 */
  onClearStashes: () => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-col">
      <div className="flex items-center gap-1 border-b border-base-300 bg-base-300/40 px-2 py-1 text-[0.7rem] font-bold tracking-wide opacity-80">
        <button
          type="button"
          className="flex flex-1 items-center gap-1 hover:opacity-100"
          onClick={() => setOpen((v) => !v)}
        >
          <span className="inline-block w-3 text-center opacity-70">{open ? "▾" : "▸"}</span>
          <span>{tr("sidebar.stashes")}</span>
        </button>
        <button
          type="button"
          title={tr("refSidebar.stashChanges")}
          aria-label={tr("refSidebar.stashChanges")}
          className="btn btn-square btn-xs btn-ghost opacity-80 hover:opacity-100"
          disabled={disabled}
          onClick={onOpenStashCreate}
        >
          {/* 下向き矢印で棚にしまう＝スタッシュ退避（Feather download 相当）。 */}
          <svg
            xmlns="http://www.w3.org/2000/svg"
            className="h-3.5 w-3.5"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
            <polyline points="7 10 12 15 17 10" />
            <line x1="12" y1="15" x2="12" y2="3" />
          </svg>
        </button>
        {/* 退避リストの全消去（git stash clear）。復元不可なので確認を挟む。
            1 件も無いときは押せないようにして誤操作の余地を減らす。 */}
        <button
          type="button"
          title={tr("refSidebar.clearAllStashesCannotBeRestored")}
          aria-label={tr("refSidebar.clearAllStashes")}
          className="btn btn-square btn-xs btn-ghost opacity-80 hover:opacity-100"
          disabled={disabled || count === 0}
          onClick={onClearStashes}
        >
          {/* ゴミ箱（Feather trash-2 相当）。 */}
          <svg
            xmlns="http://www.w3.org/2000/svg"
            className="h-3.5 w-3.5"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <polyline points="3 6 5 6 21 6" />
            <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
            <path d="M10 11v6M14 11v6" />
            <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" />
          </svg>
        </button>
        <span className="badge badge-xs badge-neutral">{count}</span>
      </div>
      {open && (
        <div className="flex flex-col border-l border-base-300/60 py-1 pl-2 ml-2">{children}</div>
      )}
    </div>
  );
}

/** サイドバー最上部の WORKSPACE 表示トグル（SourceTree 風の縦積みリスト）。
 * コミット / 履歴 は centerView（履歴グラフ系）を切り替え、閲覧 は独立軸の browseMode を
 * ON にする。閲覧が ON の間は centerView に関係なく Explorer + ビューアが出る。 */
export function WorkspaceToggle({ folder = false }: { folder?: boolean } = {}) {
  const controlsRef = useRef<HTMLDivElement>(null);
  const workspaceKind = useWorkspaceKind();
  const folderWorkspace = folder || workspaceKind === "folder";
  const fileWorkspace = workspaceKind === "file";
  const centerView = useAppStore((s) => s.centerView);
  const setCenterView = useAppStore((s) => s.setCenterView);
  const browseMode = useAppStore((s) => s.browseMode);
  const setBrowseMode = useAppStore((s) => s.setBrowseMode);
  const terminalOpen = useAppStore((s) => s.terminalOpen);
  const terminalPageOpen = useAppStore((s) => s.terminalOpen && s.terminalPresentation === "page");
  const setTerminalOpen = useAppStore((s) => s.setTerminalOpen);
  const { t } = useTerm();
  const filesTerm = t("view.files");
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!event.ctrlKey || event.shiftKey || event.altKey || event.metaKey || event.isComposing ||
          !/^[1-4]$/.test(event.key)) return;
      const { repoPath, localTab: activeLocalTab, branchSwitching } = useAppStore.getState();
      if (
        (!repoPath && !activeLocalTab) ||
        branchSwitching ||
        document.querySelector("dialog[open], .modal.modal-open")
      ) return;
      const button = controlsRef.current?.querySelector<HTMLButtonElement>('[data-workspace-key="' + event.key + '"]');
      if (!button) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      button.focus({ preventScroll: true });
      button.click();
      const page = ["staging", "history", "explorer", "terminal"][Number(event.key) - 1];
      requestAnimationFrame(() => {
        if (document.activeElement === button) focusWorkspacePage(page);
      });
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, []);
  return (
    <div className="px-2 pt-2">
      <div className="mb-1 flex flex-wrap items-center px-1 text-[0.7rem] font-semibold tracking-wide opacity-80">
        <span className="flex-1">{tr("sidebar.workspace")}</span>
        {workspaceKind && !fileWorkspace && (
          <span className="flex shrink-0">
            <FileSearchButton compact />
            <FullTextSearchButton compact />
          </span>
        )}
      </div>
      <div ref={controlsRef} className="flex flex-col">
        {!folderWorkspace && !fileWorkspace && CENTER_VIEW_OPTIONS.map((opt, index) => {
          // 履歴グラフ系（変更/履歴）は閲覧モードが OFF のときだけアクティブ表示にする。
          const active = !terminalPageOpen && !browseMode && centerView === opt.value;
          const term = t(opt.termId);
          return (
            <button
              key={opt.value}
              type="button"
              data-workspace-key={index + 1}
              aria-keyshortcuts={"Control+" + (index + 1)}
              aria-pressed={active}
              className={`flex items-center gap-1.5 rounded px-2 py-1 text-left text-xs ${
                active ? "row-selected font-medium" : "hover:bg-base-content/10"
              }`}
              onClick={() => {
                // 閲覧モードを抜けつつ履歴/変更表示へ戻す。
                setBrowseMode(false);
                if (terminalPageOpen) setTerminalOpen(false);
                setCenterView(opt.value);
              }}
              title={term.description + "（Ctrl+" + (index + 1) + "）"}
            >
              <WorkspaceIcon kind={opt.icon} />
              {term.label}
            </button>
          );
        })}
        {/* 閲覧モード（Browse / View mode）。ファイルツリー + 単一ファイルビューア。 */}
        {!fileWorkspace && <button
          type="button"
          data-workspace-key="3"
          aria-keyshortcuts="Control+3"
          aria-pressed={browseMode && !terminalOpen}
          className={`flex items-center gap-1.5 rounded px-2 py-1 text-left text-xs ${
            browseMode && !terminalOpen ? "row-selected font-medium" : "hover:bg-base-content/10"
          }`}
          onClick={() => {
            setBrowseMode(true);
            setTerminalOpen(false);
          }}
          title={filesTerm.description + "（Ctrl+3）"}
        >
          <WorkspaceIcon kind="files" />
          {filesTerm.label}
        </button>}
        {!fileWorkspace && <button
          type="button"
          data-workspace-key="4"
          data-terminal-toggle
          aria-keyshortcuts="Control+4"
          aria-pressed={terminalOpen}
          className={`flex items-center gap-1.5 rounded px-2 py-1 text-left text-xs ${
            terminalOpen ? "row-selected font-medium" : "hover:bg-base-content/10"
          }`}
          onClick={() => {
            setTerminalOpen(true);
          }}
          title={tr("refSidebar.openTerminalCtrl4")}
        >
          <WorkspaceIcon kind="terminal" />
          {tr("titleBar.terminal")}
        </button>}
      </div>
    </div>
  );
}

/**
 * Branches 専用の折りたたみセクション。共有 SidebarSection と同じ見た目だが、
 * ヘッダのカウント左に「ブランチ操作」アイコンボタンを差し込む。SidebarSection は
 * 別ファイル（共有コンポーネント）で count をヘッダ内部で描画するため、そこへ
 * ボタンを挿し込むにはここに同等のヘッダをローカル複製している。
 */
function BranchesSection({
  count,
  onOpenBranchOps,
  disabled = false,
  children,
}: {
  count: number;
  onOpenBranchOps: () => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(true);
  return (
    <div className="flex flex-col">
      <div className="flex items-center gap-1 border-b border-base-300 bg-base-300/40 px-2 py-1 text-[0.7rem] font-bold tracking-wide opacity-80">
        {/* 見出し本体（クリックで開閉）。flex-1 でアイコン+カウントを右端へ寄せる。 */}
        <button
          type="button"
          className="flex flex-1 items-center gap-1 hover:opacity-100"
          onClick={() => setOpen((v) => !v)}
        >
          <span className="inline-block w-3 text-center opacity-70">{open ? "▾" : "▸"}</span>
          <span>{tr("sidebar.branches")}</span>
        </button>
        <button type="button" className="btn btn-ghost btn-xs px-1" title={tr("settingsModal.compareBranches")}
          aria-label={tr("settingsModal.compareBranches")} disabled={disabled} onClick={() => useAppStore.getState().openBranchDiff()}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <path d="M4 7h16l-4-4m4 14H4l4 4" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
        {/* ブランチ操作サーフェスの入口。git-branch グリフを -90° 回転。 */}
        <button
          type="button"
          title={tr("refSidebar.branchOperationsCompareUpdateAllMerge")}
          aria-label={tr("branchOpsModal.branchOperations")}
          className="inline-flex shrink-0 items-center justify-center rounded p-0.5 opacity-70 hover:bg-base-content/10 hover:opacity-100"
          disabled={disabled}
          onClick={onOpenBranchOps}
        >
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden
            className="h-3.5 w-3.5 rotate-90"
          >
            <line x1="6" y1="3" x2="6" y2="15" />
            <circle cx="18" cy="6" r="3" />
            <circle cx="6" cy="18" r="3" />
            <path d="M18 9a9 9 0 0 1-9 9" />
          </svg>
        </button>
        <span className="badge badge-xs badge-neutral">{count}</span>
      </div>
      {open && (
        <div className="flex flex-col border-l border-base-300/60 py-1 pl-2 ml-2">{children}</div>
      )}
    </div>
  );
}

/** 左サイドバー: WORKSPACE トグル + 検索 + refs。Branches(Local)/Remotes は branches() から、
 * Tags/Stashes も右クリックで checkout/apply/pop/drop/削除/コピーの操作ができる。 */
export function RefSidebar() {
  const repoPath = useAppStore((s) => s.repoPath);
  const qc = useQueryClient();
  const onError = useGitErrorHandler();
  const branchesQuery = useBranchesQuery();
  const tagsQuery = useTagsQuery();
  const stashesQuery = useStashesQuery();
  const worktreesQuery = useWorktreesQuery();
  const statusQuery = useStatusQuery();
  const menu = useContextMenu();
  // worktree 行クリックで開く。既存の「リポジトリを開く」アクションをそのまま再利用する。
  const { openRepo } = useOpenRepo();
  const openBranchHistory = useAppStore((s) => s.openBranchHistory);
  const openFanout = useAppStore((s) => s.openFanout);
  const openBranchDiff = useAppStore((s) => s.openBranchDiff);
  const revealCommit = useAppStore((s) => s.revealCommit);
  const openBranchOps = useAppStore((s) => s.openBranchOps);
  const branchSwitching = useAppStore((s) => s.branchSwitching);
  const beginBranchSwitch = useAppStore((s) => s.beginBranchSwitch);
  const finishBranchSwitch = useAppStore((s) => s.finishBranchSwitch);
  // 右クリックの「追加表示」設定（既定 OFF）。ON にすると一括系マージの入口を右クリックにも出す。
  const showMergeToOne = useAppStore((s) => s.branchMenuShowMergeToOne);
  const showFanout = useAppStore((s) => s.branchMenuShowFanout);

  const [search, setSearch] = useState("");
  const q = search.trim().toLowerCase();

  const { local, remotes, remoteBranchNames } = useMemo(() => {
    const all = branchesQuery.data ?? [];
    const match = (b: Branch) => q === "" || b.name.toLowerCase().includes(q);
    return {
      local: all.filter((b) => b.kind === "localBranch" && match(b)),
      remotes: all.filter((b) => b.kind === "remoteBranch" && match(b)),
      remoteBranchNames: new Set(all.filter((b) => b.kind === "remoteBranch")
        .map((b) => b.name.slice(b.name.indexOf("/") + 1))),
    };
  }, [branchesQuery.data, q]);

  const tags = useMemo(() => {
    const all = tagsQuery.data ?? [];
    return all.filter((t) => q === "" || t.name.toLowerCase().includes(q));
  }, [tagsQuery.data, q]);

  const stashes = useMemo(() => {
    const all = stashesQuery.data ?? [];
    return all.filter(
      (s) =>
        q === "" ||
        s.message.toLowerCase().includes(q) ||
        (s.branch?.toLowerCase().includes(q) ?? false),
    );
  }, [stashesQuery.data, q]);

  const worktrees = useMemo(() => {
    const all = worktreesQuery.data ?? [];
    return all.filter(
      (w) =>
        q === "" ||
        basename(w.path).toLowerCase().includes(q) ||
        w.path.toLowerCase().includes(q) ||
        (w.branch?.toLowerCase().includes(q) ?? false),
    );
  }, [worktreesQuery.data, q]);
  const unregisteredRepositories = useMemo(() => {
    const changes = [...(statusQuery.data?.unstaged ?? []), ...(statusQuery.data?.staged ?? [])];
    const unique = new Map<string, FileChange>();
    for (const change of changes) {
      if (change.embeddedRepository) unique.set(change.path, change);
    }
    return [...unique.values()].filter((change) => q === "" || change.path.toLowerCase().includes(q));
  }, [statusQuery.data, q]);

  // §17: switch 失敗時（未保存の変更）に開く選択ダイアログの対象。
  const [switchConflict, setSwitchConflict] = useState<{
    branchName: string;
    message: string;
    raw?: string;
  } | null>(null);
  // マージ進行中で切替不可のとき開く「中止して切替 / 続ける」ダイアログの対象。
  const [mergeSwitch, setMergeSwitch] = useState<{ branchName: string } | null>(null);
  // §17: switch 成功後、切り替え先ブランチの stash を見つけたら開くプロンプトの対象。
  const [stashReturn, setStashReturn] = useState<Stash | null>(null);
  // タグ削除 / stash drop の確認ダイアログ対象（破壊的操作のため確認を挟む）。
  const [confirmTagDelete, setConfirmTagDelete] = useState<Tag | null>(null);
  const [confirmStashDrop, setConfirmStashDrop] = useState<Stash | null>(null);
  const [confirmStashClear, setConfirmStashClear] = useState(false);
  // ローカルブランチの名前変更 / 削除の対象（それぞれ NameInputDialog / ConfirmDialog を開く）。
  const [renameTarget, setRenameTarget] = useState<Branch | null>(null);
  const [confirmBranchDelete, setConfirmBranchDelete] = useState<Branch | null>(null);
  // `git branch -d` が未マージで拒否した後の、強制削除（-D）の再確認対象。
  // repoPath も保持し、リポジトリを切り替えた後に古い確認を再利用しない。
  const [confirmBranchForceDelete, setConfirmBranchForceDelete] = useState<{
    name: string;
    repoPath: string;
  } | null>(null);
  // 「Stash」ボタンで開くファイル選択つき stash 作成モーダルの開閉状態。
  const [stashCreateOpen, setStashCreateOpen] = useState(false);
  // 「worktree を作成…」で開くモーダルの対象ブランチ名（ローカル名。リモートは localTrackingName 済み）。
  const [worktreeTarget, setWorktreeTarget] = useState<string | null>(null);
  const [confirmWorktreeRemove, setConfirmWorktreeRemove] = useState<WorktreeEntry | null>(null);

  /** switch 成功のたびに 1 回だけ呼ぶ。切り替え先ブランチ (branchName) に紐づく
   * stash があれば StashReturnPrompt を開く。取得に失敗しても switch 自体の
   * 成功を邪魔しないようベストエフォートで握りつぶす。 */
  const checkStashReturn = async (branchName: string) => {
    try {
      const stashes = await workspace.stashes();
      void qc.invalidateQueries({ queryKey: refQueryKeys.stashes(repoPath) });
      const match = stashes.find((s) => s.branch === branchName);
      if (match) setStashReturn(match);
    } catch {
      // noop: stash 検出はおまけ機能。失敗しても switch は既に成功している。
    }
  };

  const switchMutation = useMutation({
    mutationFn: (name: string) => workspace.switchBranch(name),
    onMutate: () => beginBranchSwitch(),
    onSuccess: (_data, name) => {
      invalidateRepoQueries(qc, repoPath);
      void checkStashReturn(name);
    },
    onError: (err, name) => {
      if (isGitError(err) && err.kind === "uncommittedChangesBlockSwitch") {
        setSwitchConflict({ branchName: name, message: err.message, raw: err.raw });
        return;
      }
      // マージ進行中: 生の "cannot switch branch while merging" を出さず、中止/続行を選ばせる。
      if (isGitError(err) && err.kind === "mergeInProgress") {
        setMergeSwitch({ branchName: name });
        return;
      }
      onError(err);
    },
    onSettled: () => finishBranchSwitch(),
  });

  // マージ進行中ダイアログの「中止して切替」: git merge --abort → その後に切替。
  const mergeAbortSwitchMutation = useMutation({
    mutationFn: async (name: string) => {
      await workspace.mergeAbort();
      await workspace.switchBranch(name);
    },
    onSuccess: (_data, name) => {
      invalidateRepoQueries(qc, repoPath);
      setMergeSwitch(null);
      void checkStashReturn(name);
    },
    onError: (err) => {
      setMergeSwitch(null);
      onError(err);
    },
    onMutate: () => beginBranchSwitch(),
    onSettled: () => finishBranchSwitch(),
  });

  // ダイアログの 3 択（stash / keep / discard）を選んだ時の再試行。
  const switchConflictMutation = useMutation({
    mutationFn: ({ name, onConflict }: { name: string; onConflict: "stash" | "keep" | "discard" }) =>
      workspace.switchBranch(name, { onConflict }),
    onSuccess: (_data, vars) => {
      invalidateRepoQueries(qc, repoPath);
      setSwitchConflict(null);
      void checkStashReturn(vars.name);
    },
    onError: (err, vars) => {
      // 3 択（特に「持ったまま切替」）の失敗を無言にしない: ダイアログを閉じず、失敗理由
      // （翻訳メッセージ + git stderr）に差し替えて開いたままにし、別の選択肢を選べるように
      // する。バナーにも積んで確実に表面化する（詳細は SwitchConflictDialog の折りたたみ）。
      const gitErr = isGitError(err) ? err : null;
      setSwitchConflict({
        branchName: vars.name,
        message: gitErr?.message ?? tr("refSidebar.couldNotSwitchBranches"),
        raw: gitErr?.raw,
      });
      onError(err);
    },
    onMutate: () => beginBranchSwitch(),
    onSettled: () => finishBranchSwitch(),
  });

  const stashApplyMutation = useMutation({
    mutationFn: (index: number) => workspace.stashApply(index),
    onSuccess: () => {
      invalidateRepoQueries(qc, repoPath);
      void qc.invalidateQueries({ queryKey: refQueryKeys.stashes(repoPath) });
      setStashReturn(null);
    },
    onError: (err) => {
      setStashReturn(null);
      onError(err);
    },
  });

  const stashPopMutation = useMutation({
    mutationFn: (index: number) => workspace.stashPop(index),
    onSuccess: () => {
      invalidateRepoQueries(qc, repoPath);
      void qc.invalidateQueries({ queryKey: refQueryKeys.stashes(repoPath) });
      setStashReturn(null);
    },
    onError: (err) => {
      setStashReturn(null);
      onError(err);
    },
  });

  const stashDropMutation = useMutation({
    mutationFn: (index: number) => workspace.stashDrop(index),
    onSuccess: () => {
      invalidateRepoQueries(qc, repoPath);
      // stash drop 後は残りの stash の index がずれるため、一覧の再取得が必須。
      void qc.invalidateQueries({ queryKey: refQueryKeys.stashes(repoPath) });
      setConfirmStashDrop(null);
    },
    onError: (err) => {
      setConfirmStashDrop(null);
      onError(err);
    },
  });

  const stashClearMutation = useMutation({
    mutationFn: () => workspace.stashClear(),
    onSuccess: () => {
      invalidateRepoQueries(qc, repoPath);
      void qc.invalidateQueries({ queryKey: refQueryKeys.stashes(repoPath) });
      setConfirmStashClear(false);
    },
    onError: (err) => {
      setConfirmStashClear(false);
      onError(err);
    },
  });

  const stashCreateMutation = useMutation({
    mutationFn: ({ message, includeUntracked, paths }: StashCreateSubmitArgs) =>
      workspace.stashCreate(message, includeUntracked, paths),
    onSuccess: () => {
      invalidateRepoQueries(qc, repoPath);
      void qc.invalidateQueries({ queryKey: refQueryKeys.stashes(repoPath) });
      setStashCreateOpen(false);
    },
    onError,
  });

  // タグの target commit を detached HEAD で checkout する。
  const checkoutCommitMutation = useMutation({
    mutationFn: (commit: string) => workspace.checkoutCommit(commit),
    onSuccess: () => invalidateRepoQueries(qc, repoPath),
    onError,
  });

  const deleteTagMutation = useMutation({
    mutationFn: (name: string) => workspace.deleteTag(name),
    onSuccess: () => {
      invalidateRepoQueries(qc, repoPath);
      void qc.invalidateQueries({ queryKey: refQueryKeys.tags(repoPath) });
      setConfirmTagDelete(null);
    },
    onError: (err) => {
      setConfirmTagDelete(null);
      onError(err);
    },
  });

  const updateBranchMutation = useMutation({
    mutationFn: (name: string) => workspace.updateBranch(name),
    onSuccess: () => invalidateRepoQueries(qc, repoPath),
    onError,
  });

  const mergeMutation = useMutation({
    mutationFn: (name: string) => workspace.merge(name),
    onSuccess: () => invalidateRepoQueries(qc, repoPath),
    onError,
  });

  const renameBranchMutation = useMutation({
    mutationFn: ({ oldName, newName }: { oldName: string; newName: string }) =>
      workspace.renameBranch(oldName, newName),
    onSuccess: () => {
      // invalidateRepoQueries は ["branches", repoPath] を含むためサイドバーが再描画される。
      invalidateRepoQueries(qc, repoPath);
      setRenameTarget(null);
    },
    onError: (err) => {
      setRenameTarget(null);
      onError(err);
    },
  });

  const forceDeleteBranchMutation = useMutation({
    mutationFn: ({ name, repoPath: targetRepoPath }: { name: string; repoPath: string }) =>
      workspace.deleteBranch(name, true, targetRepoPath),
    onSuccess: () => {
      invalidateRepoQueries(qc, repoPath);
      setConfirmBranchForceDelete(null);
    },
    onError: (err) => {
      setConfirmBranchForceDelete(null);
      onError(err);
    },
  });

  // 安全側（-d 相当）で削除。未マージの場合だけ、同じブランチ/リポジトリに
  // 対する -D の明示確認へ進める。
  const deleteBranchMutation = useMutation({
    mutationFn: (name: string) => workspace.deleteBranch(name, false, repoPath ?? undefined),
    onSuccess: () => {
      invalidateRepoQueries(qc, repoPath);
      setConfirmBranchDelete(null);
    },
    onError: (err, name) => {
      if (isGitError(err) && err.kind === "branchNotFullyMerged" && repoPath) {
        setConfirmBranchDelete(null);
        setConfirmBranchForceDelete({ name, repoPath });
        return;
      }
      setConfirmBranchDelete(null);
      onError(err);
    },
  });

  useEffect(() => {
    if (confirmBranchForceDelete && confirmBranchForceDelete.repoPath !== repoPath) {
      setConfirmBranchForceDelete(null);
    }
  }, [confirmBranchForceDelete, repoPath]);

  // worktree 作成の成功トースト（GitErrorBanner の successNote と同様、数秒で自動的に消す）。
  const [worktreeCreated, setWorktreeCreated] = useState<string | null>(null);
  useEffect(() => {
    if (!worktreeCreated) return;
    const timer = setTimeout(() => setWorktreeCreated(null), 5000);
    return () => clearTimeout(timer);
  }, [worktreeCreated]);

  const worktreeMutation = useMutation({
    mutationFn: ({ path, branch }: { path: string; branch: string }) => workspace.addWorktree(path, branch),
    onSuccess: (_data, vars) => {
      // 新規ローカルブランチが生まれるケース（リモート追跡の DWIM）があるため branches も含めて invalidate。
      invalidateRepoQueries(qc, repoPath);
      setWorktreeCreated(vars.path);
      setWorktreeTarget(null);
    },
    onError: (err) => {
      // 既存フォルダが非空だと git がエラーにする等。モーダルは閉じてバナーに委ねる。
      setWorktreeTarget(null);
      onError(err);
    },
  });
  const removeWorktreeMutation = useMutation({
    mutationFn: (path: string) => workspace.removeWorktree(path),
    onSuccess: () => {
      setConfirmWorktreeRemove(null);
      invalidateRepoQueries(qc, repoPath);
    },
    onError,
  });

  // 切替中は作業ツリーが切り替わる途中なので、古い状態を対象にした refs/stash 操作を受け付けない。
  // 競合解決・merge abort 経由の切替も同じ保護対象にする。
  const isSwitching = branchSwitching;

  // 現在チェックアウト中（HEAD）のローカルブランチ名。「このブランチと比較…」の比較先に使う。
  const headBranchName = useMemo(
    () => (branchesQuery.data ?? []).find((b) => b.isHead)?.name ?? null,
    [branchesQuery.data],
  );

  /** ブランチ右クリック → 「このブランチと比較…」: source=右クリックしたブランチ、target=現在の HEAD。
   * 別ブランチ同士が揃う 1 アクションなので run=true で即座に比較を走らせる（HEAD 自身なら prefill のみ）。 */
  const compareMenuItem = (branch: Branch): ContextMenuItem => ({
    label: tr("refSidebar.compareWithThisBranch"),
    onClick: () => {
      if (headBranchName && headBranchName !== branch.name) {
        openBranchDiff({ source: branch.name, target: headBranchName, run: true });
      } else {
        openBranchDiff({ source: branch.name });
      }
    },
  });

  const branchMenuItems = (branch: Branch): ContextMenuItem[] => [
    {
      label: tr("refSidebar.switch", branch.name),
      onClick: () => switchMutation.mutate(branch.name),
      disabled: isSwitching || branch.isHead,
    },
    { label: "", onClick: () => {}, separator: true },
    {
      label: tr("branchOpsModal.updateToLatestFf"),
      onClick: () => updateBranchMutation.mutate(branch.name),
      disabled: isSwitching || branch.isHead,
    },
    {
      label: tr("refSidebar.mergeIntoCurrentBranch"),
      onClick: () => mergeMutation.mutate(branch.name),
      disabled: isSwitching || branch.isHead,
    },
    // 一括系マージ（fan-out）は「ブランチ操作」サーフェスへ移動。設定で ON のときだけ
    // 従来位置に近道として出す（どちらも同じ fan-out ダイアログを開く）。
    ...(showMergeToOne
      ? [
          {
            label: tr("refSidebar.mergeIntoSpecifiedBranch"),
            onClick: () => openFanout(branch.name),
          } as ContextMenuItem,
        ]
      : []),
    ...(showFanout
      ? [
          {
            label: tr("refSidebar.mergeIntoMultipleBranches"),
            onClick: () => openFanout(branch.name),
          } as ContextMenuItem,
        ]
      : []),
    { label: "", onClick: () => {}, separator: true },
    {
      label: tr("refSidebar.rename"),
      onClick: () => setRenameTarget(branch),
      disabled: isSwitching,
    },
    {
      label: tr("gitActivity.deleteBranch"),
      danger: true,
      // 現在チェックアウト中（HEAD）のブランチは削除できないため無効化する。
      disabled: isSwitching || branch.isHead,
      onClick: () => setConfirmBranchDelete(branch),
    },
    { label: "", onClick: () => {}, separator: true },
    {
      label: tr("refSidebar.createWorktree2"),
      onClick: () => setWorktreeTarget(branch.name),
      disabled: isSwitching,
    },
    { label: "", onClick: () => {}, separator: true },
    {
      label: tr("refSidebar.copyBranchName"),
      onClick: () => void copyText(branch.name),
    },
    {
      label: tr("refSidebar.showBranchHistory"),
      onClick: () => openBranchHistory(branch.name),
    },
    compareMenuItem(branch),
  ];

  const worktreeMenuItems = (worktree: WorktreeEntry): ContextMenuItem[] => [
    {
      label: tr("refSidebar.openThisWorktree"),
      onClick: () => openRepo(worktree.path),
      disabled: worktree.isCurrent,
    },
    { label: "", onClick: () => {}, separator: true },
    {
      label: tr("refSidebar.deleteWorktree"),
      danger: true,
      disabled: worktree.isCurrent || worktree.isBare,
      onClick: () => setConfirmWorktreeRemove(worktree),
    },
    { label: "", onClick: () => {}, separator: true },
    { label: tr("browseExplorer.copyPath"), onClick: () => void copyText(worktree.path) },
  ];

  // リモートブランチは「ローカル追跡ブランチを作成してチェックアウト」を先頭に、
  // 続けてコピーと履歴閲覧を提供する。チェックアウトは switchMutation（git switch
  // <shortname>）に委譲し、DWIM で同名のローカル追跡ブランチを作成/追跡させる。
  const remoteBranchMenuItems = (branch: Branch): ContextMenuItem[] => [
    {
      label: tr("refSidebar.checkOutCreateLocalTrackingBranch"),
      onClick: () => switchMutation.mutate(localTrackingName(branch.name)),
    },
    { label: "", onClick: () => {}, separator: true },
    {
      label: tr("refSidebar.createWorktree2"),
      onClick: () => setWorktreeTarget(localTrackingName(branch.name)),
    },
    { label: "", onClick: () => {}, separator: true },
    {
      label: tr("refSidebar.copyBranchName"),
      onClick: () => void copyText(branch.name),
    },
    {
      label: tr("refSidebar.showBranchHistory"),
      onClick: () => openBranchHistory(branch.name),
    },
    compareMenuItem(branch),
  ];

  const tagMenuItems = (tag: Tag): ContextMenuItem[] => [
    {
      label: tr("refSidebar.checkOutThisTagDetached"),
      onClick: () => checkoutCommitMutation.mutate(tag.target),
      disabled: isSwitching,
    },
    {
      label: tr("refSidebar.copyTagName"),
      onClick: () => void copyText(tag.name),
    },
    { label: "", onClick: () => {}, separator: true },
    {
      label: tr("gitActivity.deleteTag"),
      danger: true,
      onClick: () => setConfirmTagDelete(tag),
      disabled: isSwitching,
    },
  ];

  const stashMenuItems = (stash: Stash): ContextMenuItem[] => [
    {
      label: tr("refSidebar.viewDiff"),
      onClick: () =>
        openBranchDiff({
          source: `stash@{${stash.index}}^1`,
          target: `stash@{${stash.index}}`,
          run: true,
        }),
    },
    { label: "", onClick: () => {}, separator: true },
    {
      label: tr("refSidebar.apply"),
      onClick: () => stashApplyMutation.mutate(stash.index),
      disabled: isSwitching,
    },
    {
      label: tr("refSidebar.applyAndDeletePop"),
      onClick: () => stashPopMutation.mutate(stash.index),
      disabled: isSwitching,
    },
    {
      label: tr("refSidebar.copyMessage"),
      onClick: () => void copyText(stash.message),
    },
    { label: "", onClick: () => {}, separator: true },
    {
      label: tr("refSidebar.drop"),
      danger: true,
      onClick: () => setConfirmStashDrop(stash),
      disabled: isSwitching,
    },
  ];

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {menu.element}

      {worktreeCreated && (
        <div className="alert alert-success mx-2 mt-2 items-center gap-2 rounded-lg text-xs">
          <span className="truncate">{tr("refSidebar.createdWorktree")} {worktreeCreated}</span>
        </div>
      )}

      {isSwitching && (
        <div className="mx-2 mt-2 flex items-center gap-2 rounded-md border border-info/30 bg-info/10 px-2 py-1.5 text-xs text-info">
          <span className="loading loading-spinner loading-xs" aria-hidden="true" />
          <span>{tr("refSidebar.switchingBranches")}</span>
        </div>
      )}

      {switchConflict && (
        <SwitchConflictDialog
          branchName={switchConflict.branchName}
          message={switchConflict.message}
          raw={switchConflict.raw}
          conflictFiles={parseConflictingFiles(switchConflict.raw ?? "")}
          busy={switchConflictMutation.isPending}
          onStash={() =>
            switchConflictMutation.mutate({ name: switchConflict.branchName, onConflict: "stash" })
          }
          onKeep={() =>
            switchConflictMutation.mutate({ name: switchConflict.branchName, onConflict: "keep" })
          }
          onDiscard={() =>
            switchConflictMutation.mutate({ name: switchConflict.branchName, onConflict: "discard" })
          }
          onClose={() => setSwitchConflict(null)}
        />
      )}

      {mergeSwitch && (
        <MergeInProgressDialog
          branchName={mergeSwitch.branchName}
          busy={mergeAbortSwitchMutation.isPending}
          onAbortAndSwitch={() => mergeAbortSwitchMutation.mutate(mergeSwitch.branchName)}
          onCancel={() => setMergeSwitch(null)}
        />
      )}

      {stashReturn && (
        <StashReturnPrompt
          stash={stashReturn}
          busy={stashApplyMutation.isPending || stashPopMutation.isPending}
          onApply={() => stashApplyMutation.mutate(stashReturn.index)}
          onPop={() => stashPopMutation.mutate(stashReturn.index)}
          onDismiss={() => setStashReturn(null)}
        />
      )}

      {confirmTagDelete && (
        <ConfirmDialog
          title={tr("gitActivity.deleteTag")}
          message={tr("refSidebar.deleteTagThisCannotBeUndone", confirmTagDelete.name)}
          confirmLabel={tr("customThemeEditor.delete")}
          busy={deleteTagMutation.isPending}
          onConfirm={() => deleteTagMutation.mutate(confirmTagDelete.name)}
          onCancel={() => setConfirmTagDelete(null)}
        />
      )}

      {confirmStashDrop && (
        <ConfirmDialog
          title={tr("gitActivity.deleteStash")}
          message={tr("refSidebar.deleteStashThisCannotBeUndone", confirmStashDrop.index, confirmStashDrop.message)}
          confirmLabel={tr("customThemeEditor.delete")}
          busy={stashDropMutation.isPending}
          onConfirm={() => stashDropMutation.mutate(confirmStashDrop.index)}
          onCancel={() => setConfirmStashDrop(null)}
        />
      )}

      {confirmStashClear && (
        <ConfirmDialog
          title={tr("refSidebar.clearAllStashes")}
          message={tr("refSidebar.deleteAllStashesGitStashClear", stashes.length)}
          confirmLabel={tr("refSidebar.clearAll")}
          busy={stashClearMutation.isPending}
          onConfirm={() => stashClearMutation.mutate()}
          onCancel={() => setConfirmStashClear(false)}
        />
      )}

      {renameTarget && (
        <NameInputDialog
          title={tr("gitActivity.renameBranch")}
          label={tr("gitOpsToolbar.newBranchName")}
          placeholder={renameTarget.name}
          // 現在名をプリフィルする（NameInputDialog は initialValue に対応）。
          initialValue={renameTarget.name}
          confirmLabel={tr("action.rename")}
          busy={renameBranchMutation.isPending}
          onConfirm={(newName) => {
            // 空 or 現在名と同一なら no-op で閉じる（NameInputDialog 側でも空は確定不可）。
            if (newName === renameTarget.name) {
              setRenameTarget(null);
              return;
            }
            renameBranchMutation.mutate({ oldName: renameTarget.name, newName });
          }}
          onCancel={() => setRenameTarget(null)}
        />
      )}

      {confirmBranchDelete && (
        <ConfirmDialog
          title={tr("gitActivity.deleteBranch")}
          message={tr("refSidebar.deleteBranch", confirmBranchDelete.name)}
          confirmLabel={tr("customThemeEditor.delete")}
          busy={deleteBranchMutation.isPending}
          onConfirm={() => deleteBranchMutation.mutate(confirmBranchDelete.name)}
          onCancel={() => setConfirmBranchDelete(null)}
        />
      )}

      {confirmBranchForceDelete && confirmBranchForceDelete.repoPath === repoPath && (
        <ConfirmDialog
          title={tr("refSidebar.forceDeleteUnmergedBranch")}
          message={tr("refSidebar.branchIsNotFullyMergedInto", confirmBranchForceDelete.name)}
          confirmLabel={tr("refSidebar.yesForceDelete")}
          busy={forceDeleteBranchMutation.isPending}
          onConfirm={() =>
            forceDeleteBranchMutation.mutate({
              name: confirmBranchForceDelete.name,
              repoPath: confirmBranchForceDelete.repoPath,
            })
          }
          onCancel={() => setConfirmBranchForceDelete(null)}
        />
      )}

      {stashCreateOpen && (
        <StashCreateModal
          staged={statusQuery.data?.staged ?? []}
          unstaged={statusQuery.data?.unstaged ?? []}
          busy={stashCreateMutation.isPending}
          onConfirm={(args) => stashCreateMutation.mutate(args)}
          onCancel={() => setStashCreateOpen(false)}
        />
      )}

      {worktreeTarget && (
        <WorktreeCreateModal
          branch={worktreeTarget}
          repoPath={repoPath}
          busy={worktreeMutation.isPending}
          onConfirm={(fullPath) => worktreeMutation.mutate({ path: fullPath, branch: worktreeTarget })}
          onCancel={() => setWorktreeTarget(null)}
        />
      )}

      {confirmWorktreeRemove && (
        <ConfirmDialog
          title={tr("refSidebar.deleteWorktree")}
          message={tr("refSidebar.deleteAndItsWorkingFolder", confirmWorktreeRemove.path)}
          confirmLabel={tr("customThemeEditor.delete")}
          busy={removeWorktreeMutation.isPending}
          onConfirm={() => removeWorktreeMutation.mutate(confirmWorktreeRemove.path)}
          onCancel={() => setConfirmWorktreeRemove(null)}
        />
      )}

      {/* 非スクロールのヘッダ: WORKSPACE トグル + 検索 */}
      <div className="shrink-0 border-b border-base-300 pb-2">
        <WorkspaceToggle />
        <div className="px-2 pt-2">
          <label className="input input-xs input-bordered flex items-center gap-1 !ps-2 !pe-2">
            <span className="shrink-0 text-[0.7rem] opacity-60">🔍</span>
            <input
              type="text"
              className="grow px-0"
              placeholder={tr("sidebar.search")}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            {search && (
              <button
                type="button"
                className="shrink-0 opacity-60 hover:opacity-100"
                onClick={() => setSearch("")}
              >
                ✕
              </button>
            )}
          </label>
        </div>
      </div>

      {/* スクロール本体: refs */}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {!repoPath ? (
          <div className="flex h-full items-center justify-center p-2 text-center text-xs opacity-60">
            {tr("refSidebar.whenYouOpenARepository")}
            <br />
            {tr("refSidebar.branchesWillBeDisplayed")}
          </div>
        ) : (
          <>
            <BranchesSection count={local.length} onOpenBranchOps={openBranchOps} disabled={isSwitching}>
              {branchesQuery.isLoading && (
                <p className="px-2 py-1 text-xs opacity-60">{tr("rawFileEditorCard.loading")}</p>
              )}
              <BranchTree
                branches={local}
                remoteBranchNames={remoteBranchNames}
                searching={q !== ""}
                storageKey="gitgui.branchFolders.local"
                onSwitch={(name) => switchMutation.mutate(name)}
                onReveal={(b) => revealCommit(b.target)}
                switching={isSwitching}
                onContextMenu={(e, b) => {
                  if (!isSwitching) menu.open(e, branchMenuItems(b));
                }}
              />
              {!branchesQuery.isLoading && local.length === 0 && (
                <p className="px-2 py-1 text-xs opacity-50">
                  {q ? tr("refSidebar.noMatchingBranches") : tr("refSidebar.noLocalBranches")}
                </p>
              )}
            </BranchesSection>

            <SidebarSection title={tr("sidebar.remotes")} count={remotes.length}>
              <BranchTree
                branches={remotes}
                searching={q !== ""}
                storageKey="gitgui.branchFolders.remotes"
                onSwitch={(name) => switchMutation.mutate(localTrackingName(name))}
                onReveal={(b) => revealCommit(b.target)}
                switching={isSwitching}
                onContextMenu={(e, b) => {
                  if (!isSwitching) menu.open(e, remoteBranchMenuItems(b));
                }}
              />
              {!branchesQuery.isLoading && remotes.length === 0 && (
                <p className="px-2 py-1 text-xs opacity-50">
                  {q ? tr("refSidebar.noMatchingRemote") : tr("refSidebar.noRemoteBranches")}
                </p>
              )}
            </SidebarSection>

            <SidebarSection title={tr("sidebar.tags")} count={tags.length} defaultOpen={false}>
              {tagsQuery.isLoading && (
                <p className="px-2 py-1 text-xs opacity-60">{tr("rawFileEditorCard.loading")}</p>
              )}
              {tags.map((tag) => (
                <TagRow
                  key={tag.name}
                  tag={tag}
                  onContextMenu={(e) => {
                    if (!isSwitching) menu.open(e, tagMenuItems(tag));
                  }}
                />
              ))}
              {!tagsQuery.isLoading && tags.length === 0 && (
                <p className="px-2 py-1 text-xs opacity-50">
                  {q ? tr("refSidebar.noMatchingTags") : tr("refSidebar.noTags")}
                </p>
              )}
            </SidebarSection>

            <StashesSection
              count={stashes.length}
              onOpenStashCreate={() => setStashCreateOpen(true)}
              onClearStashes={() => setConfirmStashClear(true)}
              disabled={isSwitching}
            >
              {stashesQuery.isLoading && (
                <p className="px-2 py-1 text-xs opacity-60">{tr("rawFileEditorCard.loading")}</p>
              )}
              {stashes.map((stash) => (
                <StashRow
                  key={stash.index}
                  stash={stash}
                  onContextMenu={(e) => {
                    if (!isSwitching) menu.open(e, stashMenuItems(stash));
                  }}
                />
              ))}
              {!stashesQuery.isLoading && stashes.length === 0 && (
                <p className="px-2 py-1 text-xs opacity-50">
                  {q ? tr("refSidebar.noMatchingStashes") : tr("refSidebar.noStashes")}
                </p>
              )}
            </StashesSection>

            <SidebarSection title={tr("sidebar.worktrees")} count={worktrees.length} defaultOpen={false}>
              {worktreesQuery.isLoading && (
                <p className="px-2 py-1 text-xs opacity-60">{tr("rawFileEditorCard.loading")}</p>
              )}
              {worktrees.map((wt) => (
                <WorktreeRow
                  key={wt.path}
                  worktree={wt}
                  activeRepoPath={repoPath}
                  onOpen={(path) => openRepo(path)}
                  onContextMenu={(event) => menu.open(event, worktreeMenuItems(wt))}
                />
              ))}
              {!worktreesQuery.isLoading && worktrees.length === 0 && (
                <p className="px-2 py-1 text-xs opacity-50">
                  {q ? tr("refSidebar.noMatchingWorktree") : tr("refSidebar.noWorktrees")}
                </p>
              )}
            </SidebarSection>

            {unregisteredRepositories.length > 0 && (
              <SidebarSection title={tr("sidebar.submodules")} count={unregisteredRepositories.length} defaultOpen>
                {unregisteredRepositories.map((change) => (
                  <UnregisteredRepositoryRow
                    key={change.path}
                    change={change}
                    repoPath={repoPath}
                    onOpen={openRepo}
                  />
                ))}
              </SidebarSection>
            )}
          </>
        )}
      </div>
    </div>
  );
}
