import { tr } from "../../lib/i18n";
import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Group, Panel, Separator, useDefaultLayout } from "react-resizable-panels";

import { formatCommitDateTime, shortId } from "../../lib/commit";
import { copyText } from "../../lib/clipboard";
import { workspace } from "../../services";
import type { Commit } from "../../domain/types";
import { useAppStore } from "../../store/app";
import { invalidateRepoQueries } from "../hooks/queries";
import { useGitErrorHandler } from "../hooks/useGitError";
import { useContextMenu, type ContextMenuItem } from "../common/ContextMenu";
import { DEFAULT_DIFF_OPTIONS } from "../diff/diffTarget";
import { BranchDiffSurface, buildBranchDiffTarget } from "../diff/BranchDiffSurface";
import { routeDiffPath } from "../diff/diffRouting";
import { DiffToolbar } from "../diff/DiffToolbar";
import { useFileHistoryQuery } from "./fileHistoryQueries";

// パネル幅を localStorage に永続化するためのストレージ（他ビューと同じパターン）。
const layoutStorage = typeof localStorage !== "undefined" ? localStorage : undefined;
// このモーダル固有の左右分割レイアウト ID（共有 layout.ts には足さずローカルに持つ）。
const LAYOUT_ID_FILE_HISTORY = "gitgui.layout.fileHistory.v1";

/**
 * 破棄的操作（作業ツリーへの上書き）用の軽量確認ダイアログ。RefSidebar の ConfirmDialog と
 * 同じ modal スタイルをローカルに持つ（共有ファイルは新設しない方針）。
 */
function ConfirmDialog({
  message,
  busy = false,
  onConfirm,
  onCancel,
}: {
  message: string;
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
      <div className="modal-box flex w-[30rem] max-w-[92vw] flex-col gap-3">
        <h3 className="text-base font-semibold">{tr("fileHistoryModal.applyToWorkingTree")}</h3>
        <p className="text-sm opacity-80">{message}</p>
        <div className="mt-2 flex justify-end gap-2">
          <button type="button" className="btn btn-sm btn-neutral" disabled={busy} onClick={onCancel}>
            {tr("confirmDialog.cancel")}
          </button>
          <button type="button" className="btn btn-sm btn-error" disabled={busy} onClick={onConfirm}>
            {tr("fileHistoryModal.overwrite")}
          </button>
        </div>
      </div>
      <div className="modal-backdrop" onClick={busy ? undefined : onCancel} />
    </div>
  );
}

/**
 * 「このファイルの履歴」モーダル（SourceTree 風の 2 ペインレビュー）。
 * 左ペイン = 対象パスを触ったコミット一覧、右ペイン = 選択コミットがこのファイルに
 * 加えた差分ビューアー。
 *
 * - 左クリック: そのコミットをビューア用にローカル選択（モーダルは閉じない）。
 * - 右クリック: 「このコミットにジャンプ」/「作業ツリーに反映」/「SHA をコピー」。
 *
 * DiffModal / GraphModal と同じ開閉パターン（対象パスの有無で表示判定、Escape /
 * backdrop / ✕ で閉じる）。前面タイトルバーの下に出すため items-start + mt-[2.5rem]。
 */
export function FileHistoryModal() {
  const path = useAppStore((s) => s.fileHistoryPath);
  const repoPath = useAppStore((s) => s.repoPath);
  const closeFileHistory = useAppStore((s) => s.closeFileHistory);
  const revealCommit = useAppStore((s) => s.revealCommit);
  const qc = useQueryClient();
  const onError = useGitErrorHandler();
  const menu = useContextMenu();

  const open = Boolean(path);
  const historyQuery = useFileHistoryQuery(path);
  const commits = useMemo(() => historyQuery.data ?? [], [historyQuery.data]);

  // 左右分割（コミット一覧｜ビューア）のドラッグ幅。localStorage に永続化。
  const splitLayout = useDefaultLayout({
    id: LAYOUT_ID_FILE_HISTORY,
    panelIds: ["commits", "viewer"],
    storage: layoutStorage,
  });

  // ビューア用に選択中のコミット（グラフ選択とは別のローカル状態）。
  const [selectedCommitId, setSelectedCommitId] = useState<string | null>(null);
  // 「作業ツリーに反映」の確認対象。
  const [confirmRestore, setConfirmRestore] = useState<Commit | null>(null);

  // 一覧が読み込まれたら、まだ選択が無い/一覧外なら先頭（最新）を既定選択にする。
  useEffect(() => {
    if (commits.length === 0) {
      setSelectedCommitId(null);
      return;
    }
    setSelectedCommitId((prev) =>
      prev && commits.some((c) => c.id === prev) ? prev : commits[0].id,
    );
  }, [commits]);

  // Escape で閉じる（モーダル表示中のみ）。
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeFileHistory();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, closeFileHistory]);

  const restoreMutation = useMutation({
    mutationFn: (commitId: string) => workspace.restoreSource([path as string], commitId),
    onSuccess: () => {
      invalidateRepoQueries(qc, repoPath);
      setConfirmRestore(null);
      closeFileHistory();
    },
    onError: (err) => {
      setConfirmRestore(null);
      onError(err);
    },
  });

  // 選択コミットがこのファイルに加えた差分（commit vs 第1親）。パスで絞って取得する。
  const scopedDiffQuery = useQuery({
    queryKey: ["fileHistoryDiff", repoPath, selectedCommitId, path],
    queryFn: ({ signal }) =>
      workspace.diff({
        source: { kind: "commit", id: selectedCommitId as string },
        path: path as string,
        options: DEFAULT_DIFF_OPTIONS,
      }, signal),
    enabled: repoPath !== null && Boolean(selectedCommitId) && Boolean(path),
  });

  const scopedFileDiff = useMemo(() => {
    const diffs = scopedDiffQuery.data;
    if (!diffs || diffs.length === 0) return undefined;
    return diffs.find((f) => f.newPath === path || f.oldPath === path) ?? diffs[0];
  }, [scopedDiffQuery.data, path]);

  // リネーム取りこぼしの復元。
  // `git diff --find-renames <commit>^ <commit> -- <path>` はパススペックを rename 検出
  // より先に適用するため、リネームコミットでは相方（旧削除 or 新追加）がスペック外に
  // 落ち、rename 検出が成立しない。結果 1 コミットが「片側だけ」として返る:
  //   - 新パスの履歴を見ている場合 → oldPath を持たない "added"
  //   - 旧パスの履歴を見ている場合 → newPath を失った "deleted"
  // どちらも buildBranchDiffTarget が追加/削除扱いになり、リネームの相手側（before/after）が
  // 空になる＝old→new の対応が出ない。さらに稀にパス絞り結果にこのファイルの
  // エントリ自体が無い（undefined）こともある。
  // そこで scoped 結果が「無い/added/deleted」＝rename の片側になり得るときは、パス絞り
  // なしの全 diff を引き直す。全 diff は旧削除＋新追加を両方含むので rename 検出が成立し、
  // oldPath+newPath 揃った "renamed" エントリを復元できる。真の新規作成/削除コミットでは
  // 全 diff でも added/deleted のままなので、そのまま追加/削除として扱われる。
  // scoped が解決するまで（isSuccess 前）は probe を張らない（modified など通常ケースで
  // 毎回無駄な全 diff を投げないため）。
  const needsRenameProbe =
    scopedDiffQuery.isSuccess &&
    (!scopedFileDiff ||
      scopedFileDiff.status === "added" ||
      scopedFileDiff.status === "deleted");
  const fullDiffQuery = useQuery({
    queryKey: ["fileHistoryFullDiff", repoPath, selectedCommitId],
    queryFn: ({ signal }) =>
      workspace.diffFiles({
        source: { kind: "commit", id: selectedCommitId as string },
        options: DEFAULT_DIFF_OPTIONS,
      }, signal),
    enabled: repoPath !== null && Boolean(selectedCommitId) && needsRenameProbe,
  });

  const fileDiff = useMemo(() => {
    if (needsRenameProbe && fullDiffQuery.data) {
      const match = fullDiffQuery.data.find((f) => f.newPath === path || f.oldPath === path);
      if (match) return match; // rename ならここで oldPath 付きエントリが得られる。
    }
    return scopedFileDiff;
  }, [scopedFileDiff, needsRenameProbe, fullDiffQuery.data, path]);

  // 全 diff を待っている間はローディング扱い（false のちらつき/空表示を避ける）。
  // 全 diff の失敗は致命ではないので scoped 側にフォールバックし、エラーは scoped のみ見る。
  const diffLoading = scopedDiffQuery.isLoading || (needsRenameProbe && fullDiffQuery.isLoading);
  const diffError = scopedDiffQuery.isError;

  const selectedCommit = useMemo(
    () => commits.find((c) => c.id === selectedCommitId) ?? null,
    [commits, selectedCommitId],
  );

  // Monaco 差分サーフェス用の DiffTarget（選択コミット vs 第1親）。
  // parentId = 第1親（根コミットなら自身の id を渡す。added/root は status が null 側を駆動）。
  // modifiedRefId(commitId) = 選択コミット自身。
  const diffTarget = useMemo(() => {
    if (!fileDiff || !selectedCommit) return null;
    const commitId = selectedCommit.id;
    const parentId = selectedCommit.parents[0] ?? commitId;
    return buildBranchDiffTarget(fileDiff, parentId, commitId);
  }, [fileDiff, selectedCommit]);

  if (!open) return null;

  const commitMenuItems = (commit: Commit): ContextMenuItem[] => [
    {
      label: tr("fileHistoryModal.jumpToThisCommit"),
      onClick: () => {
        revealCommit(commit.id);
        closeFileHistory();
      },
    },
    {
      label: tr("fileHistoryModal.applyThisVersionToWorkingTree"),
      onClick: () => setConfirmRestore(commit),
    },
    { label: "", onClick: () => {}, separator: true },
    {
      label: tr("fileHistoryModal.copySha"),
      onClick: () => void copyText(commit.id),
    },
  ];

  return (
    <div className="modal modal-open items-start" role="dialog">
      {menu.element}

      {confirmRestore && (
        <ConfirmDialog
          message={tr("fileHistoryModal.thisVersionWillOverwriteInThe", path)}
          busy={restoreMutation.isPending}
          onConfirm={() => restoreMutation.mutate(confirmRestore.id)}
          onCancel={() => setConfirmRestore(null)}
        />
      )}

      {/* 上寄せ(items-start)＋mt-[2.5rem]：前面のタイトルバーの下に出す（GraphModal と同じ規約）。 */}
      <div className="modal-box mt-[2.5rem] flex h-[calc(100vh-3rem)] max-h-[calc(100vh-3rem)] w-[80vw] max-w-[80vw] flex-col overflow-hidden p-0">
        <div className="flex shrink-0 items-center justify-between border-b border-base-300 px-2 py-1 text-xs">
          <span className="min-w-0 flex-1 truncate opacity-80" title={path ?? undefined}>
            {tr("fileHistoryModal.fileHistory")} {path}
          </span>
          <button
            type="button"
            className="btn btn-circle btn-xs btn-neutral"
            aria-label={tr("browseSpreadsheetView.close")}
            title={tr("errorDetailModal.closeEsc")}
            onClick={closeFileHistory}
          >
            ✕
          </button>
        </div>

        <Group
          orientation="horizontal"
          defaultLayout={splitLayout.defaultLayout}
          onLayoutChanged={splitLayout.onLayoutChanged}
          className="min-h-0 min-w-0 flex-1"
        >
          {/* 左ペイン: コミット一覧（自前の overflow-y-auto でスクロール） */}
          <Panel
            id="commits"
            defaultSize={35}
            minSize={20}
            className="flex min-h-0 min-w-0 flex-col border-r border-base-300"
          >
            <div className="min-h-0 flex-1 overflow-y-auto">
              {historyQuery.isLoading && (
                <p className="px-2 py-2 text-xs opacity-60">{tr("rawFileEditorCard.loading")}</p>
              )}
              {historyQuery.isError && (
                <p className="px-2 py-2 text-xs text-error">{tr("fileHistoryModal.failedToRetrieveHistory")}</p>
              )}
              {historyQuery.isSuccess && commits.length === 0 && (
                <p className="px-2 py-2 text-xs opacity-60">{tr("fileHistoryModal.noCommitChangedThisFile")}</p>
              )}
              {commits.map((commit) => {
                const active = commit.id === selectedCommitId;
                return (
                  <button
                    key={commit.id}
                    type="button"
                    className={`flex w-full items-start gap-2 border-b border-base-300/60 px-2 py-1.5 text-left text-xs ${
                      active ? "row-selected" : "hover:bg-base-content/10"
                    }`}
                    onClick={() => setSelectedCommitId(commit.id)}
                    onContextMenu={(e) => menu.open(e, commitMenuItems(commit))}
                  >
                    <span className="shrink-0 font-mono text-accent">{shortId(commit.id)}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">{commit.summary}</span>
                      <span className="block truncate opacity-60">
                        {commit.author.name} ・ {formatCommitDateTime(commit.author)}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          </Panel>

          <Separator className="w-1 shrink-0 bg-base-300 transition-colors hover:bg-primary" />

          {/* 右ペイン: 差分ビューア（Monaco）。BranchDiffSurface は自身の高さを埋めるので
              flex min-h-0 flex-col で確定した高さを与える（BranchDiffModal と同じ規約）。 */}
          <Panel id="viewer" defaultSize={65} minSize="200px" className="flex min-h-0 min-w-0 flex-col">
            {!selectedCommitId ? (
              <p className="px-3 py-2 text-xs opacity-60">{tr("fileHistoryModal.selectACommit")}</p>
            ) : diffLoading ? (
              <p className="px-3 py-2 text-xs opacity-60">{tr("rawFileEditorCard.loading")}</p>
            ) : diffError ? (
              <p className="px-3 py-2 text-xs text-error">{tr("fileHistoryModal.failedToRetrieveDiff")}</p>
            ) : diffTarget ? (
              <>
                {routeDiffPath(diffTarget.path) === "psd" && <DiffToolbar title={diffTarget.path} />}
                <BranchDiffSurface target={diffTarget} />
              </>
            ) : (
              <p className="px-3 py-2 text-xs opacity-60">
                {tr("fileHistoryModal.thisCommitHasNoChangesTo")}
              </p>
            )}
          </Panel>
        </Group>
      </div>
      <div className="modal-backdrop" onClick={closeFileHistory} />
    </div>
  );
}
