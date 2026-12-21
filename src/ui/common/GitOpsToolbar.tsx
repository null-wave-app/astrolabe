import { tr } from "../../lib/i18n";
import { useEffect, useState, type ReactNode } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { open as openDialog } from "@tauri-apps/plugin-dialog";

import { workspace } from "../../services";
import { useAppStore } from "../../store/app";
import { useGitErrorHandler } from "../hooks/useGitError";
import { invalidateRepoQueries } from "../hooks/queries";
import { SyncActions } from "./SyncActions";
import { basename, joinPath } from "../../lib/path";

function suggestedWorktreeFolder(repoPath: string | null, branch: string) {
  const leaf = branch.trim().split("/").filter(Boolean).pop() || "branch";
  return `${basename(repoPath) || "repo"}-${leaf}`;
}

/** ＋ブランチ用。worktree を選ぶ場合は、現在の作業ツリーを切り替えずに新規ブランチを
 * 専用フォルダへチェックアウトする。フォルダ選択は OS ネイティブの picker を使う。 */
function CreateBranchDialog({
  repoPath,
  busy,
  onConfirm,
  onCancel,
}: {
  repoPath: string | null;
  busy: boolean;
  onConfirm: (name: string, worktreePath?: string) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState("");
  const [withWorktree, setWithWorktree] = useState(false);
  const [worktreePath, setWorktreePath] = useState("");
  const trimmedName = name.trim();
  const submit = () => {
    if (!trimmedName || busy || (withWorktree && !worktreePath)) return;
    onConfirm(trimmedName, withWorktree ? worktreePath : undefined);
  };
  const pickFolder = async () => {
    const selected = await openDialog({ directory: true, multiple: false });
    if (typeof selected === "string") setWorktreePath(joinPath(selected, suggestedWorktreeFolder(repoPath, trimmedName)));
  };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onCancel]);
  return (
    <div className="modal modal-open" role="dialog">
      <div className="modal-box flex w-[32rem] max-w-[92vw] flex-col gap-3">
        <h3 className="text-base font-semibold">{tr("gitOpsToolbar.newBranchFromCurrentHead")}</h3>
        <label className="flex flex-col gap-1 text-sm">
          {tr("gitOpsToolbar.newBranchName")}
          <input autoFocus type="text" className="input input-sm input-bordered" placeholder="feature/my-branch"
            value={name} disabled={busy} onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); submit(); } }} />
        </label>
        <label className="flex cursor-pointer items-center gap-2 text-sm">
          <input type="checkbox" className="checkbox checkbox-sm" checked={withWorktree} disabled={busy}
            onChange={(e) => setWithWorktree(e.target.checked)} />
          {tr("gitOpsToolbar.createThisBranchInASeparate")}
        </label>
        {withWorktree && (
          <div className="flex flex-col gap-2 rounded bg-base-200 p-3 text-sm">
            <p className="text-xs opacity-70">{tr("gitOpsToolbar.withoutSwitchingTheCurrentFolderCreate")}</p>
            <div className="flex items-center gap-2">
              <button type="button" className="btn btn-sm btn-neutral shrink-0" disabled={busy} onClick={() => void pickFolder()}>
                {tr("gitOpsToolbar.chooseInExplorer")}
              </button>
            </div>
            <label className="flex flex-col gap-1 text-xs">
              {tr("gitOpsToolbar.fullPathToTheDestinationFolder")}
              <input type="text" className="input input-sm input-bordered font-mono" value={worktreePath} disabled={busy}
                placeholder="D:\\worktrees\\myrepo-feature" onChange={(e) => setWorktreePath(e.target.value)} />
            </label>
            <span className="text-xs opacity-60">{tr("gitOpsToolbar.specifyAFolderThatDoesNot")}</span>
          </div>
        )}
        <div className="mt-2 flex justify-end gap-2">
          <button type="button" className="btn btn-sm" disabled={busy} onClick={onCancel}>{tr("confirmDialog.cancel")}</button>
          <button type="button" className="btn btn-sm btn-primary" disabled={busy || !trimmedName || (withWorktree && !worktreePath)} onClick={submit}>
            {busy && <span className="loading loading-spinner loading-xs" />}
            {withWorktree ? tr("gitOpsToolbar.create") : tr("gitOpsToolbar.createAndSwitch")}
          </button>
        </div>
      </div>
      <div className="modal-backdrop" onClick={busy ? undefined : onCancel} />
    </div>
  );
}

/**
 * Git 操作ツールバーの共通コンポーネント。左から ⚙ / Fetch / Pull / Push / ＋ブランチ。
 * リポジトリ設定は元のRepo画面内の左端に置く（タイトルバーには出さない）。
 *
 * - `rightSlot`: ＋ ブランチの直後に差し込む view 固有ボタン（履歴側は 🔍 検索を渡す）。
 * - `children`: 行末（ml-auto クラスタ等）に置く view 固有要素（履歴側の 表示ブランチ select /
 *   件数 / 拡大 など）。
 * - `showGitOps`: 設定/Sync/＋ブランチ を出すか（override＝読み取り専用の履歴調査ビューでは false。
 *   その場合でも rightSlot / children は描画する）。既定 true。
 *
 * 「ここに新規ブランチ…」(commitId 起点) は別フローなので本コンポーネントは扱わない。
 */
export function GitOpsToolbar({
  rightSlot,
  children,
  showGitOps = true,
}: {
  rightSlot?: ReactNode;
  children?: ReactNode;
  showGitOps?: boolean;
}) {
  const repoPath = useAppStore((s) => s.repoPath);
  const setRepoSettingsOpen = useAppStore((s) => s.setRepoSettingsOpen);
  const qc = useQueryClient();
  const onError = useGitErrorHandler();
  const [newBranchOpen, setNewBranchOpen] = useState(false);

  // 現在の HEAD に新規ブランチを作ってそのまま切り替える（from を渡さない createBranch は
  // 現在の HEAD 位置に作る）。commit 右クリックの「ここに新規ブランチ…」とは別フロー。
  const createBranchAtHeadMutation = useMutation({
    mutationFn: async ({ name, worktreePath }: { name: string; worktreePath?: string }) => {
      if (worktreePath) await workspace.createWorktree(worktreePath, name);
      else {
        await workspace.createBranch(name);
        await workspace.switchBranch(name);
      }
    },
    onSuccess: () => {
      invalidateRepoQueries(qc, repoPath);
      setNewBranchOpen(false);
    },
    onError,
  });

  return (
    <div className="flex shrink-0 items-center gap-2 overflow-hidden border-b border-base-300 px-2 py-1">
      {showGitOps && (
        <>
          <button
            type="button"
            className="btn btn-xs btn-ghost border border-base-300 shrink-0"
            title={tr("gitOpsToolbar.repositorySettings")}
            aria-label={tr("gitOpsToolbar.repositorySettings")}
            disabled={!repoPath}
            onClick={() => setRepoSettingsOpen(true)}
          >
            ⚙
          </button>
          <SyncActions />
          {repoPath && (
            // ブランチ操作だけ淡く色を付けて、Fetch/Pull/Push（同期系）と役割を見分けやすくする。
            // btn-outline btn-primary は文字と枠だけに色が乗るので、並びの重さは変わらない。
            <button
              type="button"
              className="btn btn-xs btn-outline btn-primary shrink-0"
              title={tr("gitOpsToolbar.newBranchFromCurrentHead")}
              aria-label={tr("gitOpsToolbar.newBranchFromCurrentHead")}
              onClick={() => setNewBranchOpen(true)}
            >
              {tr("gitOpsToolbar.branch")}
            </button>
          )}
        </>
      )}
      {rightSlot}
      {children}

      {newBranchOpen && (
        <CreateBranchDialog
          repoPath={repoPath}
          busy={createBranchAtHeadMutation.isPending}
          onConfirm={(name, worktreePath) => createBranchAtHeadMutation.mutate({ name, worktreePath })}
          onCancel={() => setNewBranchOpen(false)}
        />
      )}
    </div>
  );
}
