import { tr } from "../../lib/i18n";
import { useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import { workspace } from "../../services";
import type { Commit } from "../../domain/types";
import { useAppStore } from "../../store/app";
import { useGitErrorHandler } from "../hooks/useGitError";
import { invalidateRepoQueries, useBranchesQuery } from "../hooks/queries";

/**
 * Push 確認ダイアログ。共有 ConfirmDialog は作らない方針（RefSidebar と同様）なので
 * ここにローカル定義する。push 予定コミット一覧（取得できたとき）を出す。
 */
function PushConfirmDialog({
  target,
  branch,
  hasUpstream,
  loading,
  commits,
  busy,
  onConfirm,
  onCancel,
}: {
  target: string;
  branch: string;
  hasUpstream: boolean;
  loading: boolean;
  commits: Commit[] | null;
  busy: boolean;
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

  // upstream 設定済みで outgoing が空 = up-to-date（push しても何も起きない）。
  const upToDate = hasUpstream && commits != null && commits.length === 0;

  return (
    <div className="modal modal-open" role="dialog">
      <div className="modal-box flex w-[34rem] max-w-[92vw] flex-col gap-3">
        <h3 className="text-base font-semibold">{tr("syncActions.confirmPush")}</h3>

        {loading ? (
          <p className="text-sm opacity-80">{tr("syncActions.checking")}</p>
        ) : !hasUpstream ? (
          <p className="text-sm opacity-80">
            {tr("syncActions.newBranch")} <span className="font-mono">{branch}</span> {tr("syncActions.willBePushedToTheRemote")}
          </p>
        ) : upToDate ? (
          <p className="text-sm opacity-80">{tr("syncActions.thereAreNoCommitsToPush")}</p>
        ) : commits && commits.length > 0 ? (
          <>
            <p className="text-sm opacity-80">
              {tr("syncActions.commitsToPush", target, commits.length)}
            </p>
            <ul className="max-h-64 overflow-y-auto rounded-md bg-base-200 p-1 text-xs">
              {commits.map((c) => (
                <li key={c.id} className="flex gap-2 px-1 py-0.5">
                  <span className="shrink-0 font-mono opacity-60">{c.id.slice(0, 7)}</span>
                  <span className="truncate">{c.summary}</span>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p className="text-sm opacity-80">
            {tr("syncActions.pushTo", target)}
          </p>
        )}

        <div className="mt-2 flex justify-end gap-2">
          <button type="button" className="btn btn-sm btn-neutral" disabled={busy} onClick={onCancel}>
            {tr("confirmDialog.cancel")}
          </button>
          <button
            type="button"
            className="btn btn-sm btn-primary"
            disabled={busy || upToDate}
            onClick={onConfirm}
          >
            Push
          </button>
        </div>
      </div>
      <div className="modal-backdrop" onClick={busy ? undefined : onCancel} />
    </div>
  );
}

/**
 * Fetch / Pull / Push とカレントブランチの ahead/behind 表示。
 * 実行中はスピナー+無効化、成功で repo 系クエリを invalidate、失敗は GitErrorBanner へ。
 * Pull は当面 merge（rebase なし）。Push はいきなり実行せず確認ダイアログを挟む。
 */
export function SyncActions() {
  const repoPath = useAppStore((s) => s.repoPath);
  const qc = useQueryClient();
  const onError = useGitErrorHandler();
  const branchesQuery = useBranchesQuery();

  const head = branchesQuery.data?.find((b) => b.isHead);
  const ahead = head?.ahead ?? 0;
  const behind = head?.behind ?? 0;

  const invalidate = () => invalidateRepoQueries(qc, repoPath);

  const fetchMutation = useMutation({
    mutationFn: () => workspace.fetch(undefined, true),
    onSuccess: invalidate,
    onError,
  });
  const pullMutation = useMutation({
    mutationFn: () => workspace.pull({ rebase: false }, true),
    onSuccess: invalidate,
    onError,
  });
  const pushMutation = useMutation({
    mutationFn: () => workspace.push(undefined, true),
    onSuccess: invalidate,
    onError,
  });

  // ── Push 確認 ──
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [loadingOutgoing, setLoadingOutgoing] = useState(false);
  const [outgoing, setOutgoing] = useState<Commit[] | null>(null);
  // 送信先の表示名（upstream があればそれ、無ければ汎用）。
  const target = head?.upstream ?? tr("terms.remote");

  const openPushConfirm = async () => {
    setConfirmOpen(true);
    setLoadingOutgoing(true);
    setOutgoing(null);
    try {
      // backend は refs をそのまま git log に渡すのでリビジョン範囲で outgoing が返る。
      const commits = await workspace.log({ skip: 0, limit: 50, refs: ["@{upstream}..HEAD"] });
      setOutgoing(commits);
    } catch {
      // upstream 未設定等: 列挙は省略して汎用確認だけ出す（push は既存どおり実行可能）。
      setOutgoing(null);
    } finally {
      setLoadingOutgoing(false);
    }
  };

  const confirmPush = () => {
    setConfirmOpen(false);
    pushMutation.mutate();
  };

  const anyBusy = fetchMutation.isPending || pullMutation.isPending || pushMutation.isPending;
  const disabled = !repoPath || anyBusy;

  const btn = (
    label: string,
    pending: boolean,
    onClick: () => void,
    badge?: string,
    title?: string,
  ) => (
    <button
      type="button"
      className="btn btn-xs btn-ghost gap-1 border border-base-300"
      disabled={disabled}
      title={title}
      onClick={onClick}
    >
      {pending && <span className="loading loading-spinner loading-xs" />}
      {label}
      {badge && <span className="badge badge-xs badge-primary">{badge}</span>}
    </button>
  );

  return (
    <div className="flex shrink-0 items-center gap-1">
      {btn("Fetch", fetchMutation.isPending, () => fetchMutation.mutate(), undefined, "git fetch")}
      {btn(
        "Pull",
        pullMutation.isPending,
        () => pullMutation.mutate(),
        behind > 0 ? `↓${behind}` : undefined,
        "git pull (merge)",
      )}
      {btn(
        "Push",
        pushMutation.isPending,
        () => {
          if (!disabled) void openPushConfirm();
        },
        ahead > 0 ? `↑${ahead}` : undefined,
        "git push",
      )}

      {confirmOpen && (
        <PushConfirmDialog
          target={target}
          branch={head?.name ?? "(current)"}
          hasUpstream={Boolean(head?.upstream)}
          loading={loadingOutgoing}
          commits={outgoing}
          busy={pushMutation.isPending}
          onConfirm={confirmPush}
          onCancel={() => setConfirmOpen(false)}
        />
      )}
    </div>
  );
}
