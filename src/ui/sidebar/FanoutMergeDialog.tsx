import { tr } from "../../lib/i18n";
import { useEffect, useMemo, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import { workspace } from "../../services";
import type {
  Branch,
  FanoutOutcome,
  FanoutResult,
  MergeOutcome,
  MergePreview,
} from "../../domain/types";
import { useAppStore } from "../../store/app";
import { useGitErrorHandler } from "../hooks/useGitError";
import { invalidateRepoQueries, useBranchesQuery } from "../hooks/queries";

/**
 * fan-out 逆マージダイアログ（§6）。
 *
 * 1 つの source ブランチを、選んだ複数の target ブランチへ一括でマージする、
 * 強力な操作。誤操作を防ぐため必ず二段階にする:
 *   1. プレビュー（mergePreview、非破壊）で各 target の見込み（最新/FF/クリーン/コンフリクト）を確認
 *   2. 「クリーン/FF のみ実行」で、コンフリクトが見込まれる/既に最新の target を除外して
 *      実際にマージする（fanoutMerge）。実行前にもう一度インライン確認を挟む。
 *
 * target の選択やプレビュー結果は source が変わる（別ブランチから開き直す）たびにリセットする。
 */

const PREVIEW_BADGE: Record<MergeOutcome, { label: string; className: string }> = {
  upToDate: { label: tr("branchDiffModal.latest"), className: "badge-ghost" },
  fastForward: { label: "FF", className: "badge-info" },
  clean: { label: tr("fanoutMergeDialog.clean"), className: "badge-success" },
  conflict: { label: tr("fanoutMergeDialog.conflict"), className: "badge-error" },
};

const RESULT_BADGE: Record<FanoutOutcome, { label: string; className: string }> = {
  upToDate: { label: tr("branchDiffModal.latest"), className: "badge-ghost" },
  fastForward: { label: "FF ✓", className: "badge-info" },
  merged: { label: tr("fanoutMergeDialog.merged"), className: "badge-success" },
  conflict: { label: tr("fanoutMergeDialog.conflictSkipped"), className: "badge-error" },
  error: { label: tr("fanoutMergeDialog.error"), className: "badge-error" },
};

/** プレビューで clean/fastForward のものだけが実行対象（conflict/upToDate は除外）。 */
function isExecutable(outcome: MergeOutcome): boolean {
  return outcome === "clean" || outcome === "fastForward";
}

/**
 * ブランチ一覧を検索クエリ（部分一致・大小文字区別なし）で絞り込む。
 * 空クエリはそのまま全件を返す。選択状態はこの関数の外（呼び出し側の state）で
 * 保持されるため、絞り込みで選択が消えることはない。
 */
export function filterBranchesByQuery<T extends { name: string }>(branches: T[], query: string): T[] {
  const q = query.trim().toLowerCase();
  if (!q) return branches;
  return branches.filter((b) => b.name.toLowerCase().includes(q));
}

function PreviewRow({ preview }: { preview: MergePreview }) {
  const badge = PREVIEW_BADGE[preview.outcome];
  return (
    <tr>
      <td className="font-mono text-xs">{preview.branch}</td>
      <td>
        <span className={`badge badge-sm ${badge.className}`}>{badge.label}</span>
      </td>
      <td className="text-xs opacity-70">
        {preview.outcome === "conflict" && preview.conflictFiles && preview.conflictFiles.length > 0 && (
          <details>
            <summary className="cursor-pointer select-none">
              {preview.conflictFiles.length} {tr("fanoutMergeDialog.conflictingFiles")}
            </summary>
            <ul className="mt-1 max-h-24 list-disc overflow-y-auto pl-4 font-mono">
              {preview.conflictFiles.map((f) => (
                <li key={f} className="truncate" title={f}>
                  {f}
                </li>
              ))}
            </ul>
          </details>
        )}
      </td>
    </tr>
  );
}

function ResultRow({ result }: { result: FanoutResult }) {
  const badge = RESULT_BADGE[result.outcome];
  return (
    <tr>
      <td className="font-mono text-xs">{result.branch}</td>
      <td>
        <span className={`badge badge-sm ${badge.className}`}>{badge.label}</span>
      </td>
      <td className="text-xs">
        {result.pushed && <span className="badge badge-sm badge-primary">push ✓</span>}
      </td>
      <td className="max-w-64 truncate text-xs opacity-70" title={result.message}>
        {result.message}
      </td>
    </tr>
  );
}

export function FanoutMergeDialog() {
  const source = useAppStore((s) => s.fanoutSource);
  const close = useAppStore((s) => s.closeFanout);
  const repoPath = useAppStore((s) => s.repoPath);
  const qc = useQueryClient();
  const onError = useGitErrorHandler();
  const branchesQuery = useBranchesQuery();

  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirming, setConfirming] = useState(false);
  const [filterQuery, setFilterQuery] = useState("");
  // リモート追跡ブランチもマージ先候補に含めるか（既定 OFF）。ON でも「リモートへ直接 push」は
  // しない: 選ばれたリモートブランチは backend が一度ローカル化してからマージする（下の注記参照）。
  const [includeRemote, setIncludeRemote] = useState(false);

  const open = source !== null;

  const previewMutation = useMutation({
    mutationFn: (branches: string[]) => workspace.mergePreview(source ?? "", branches),
    onError,
  });

  const fanoutMutation = useMutation({
    // このダイアログはローカルブランチへのマージのみを行う（push は手動）。backend は
    // push フラグを受け取るが、ここでは常に false で呼ぶ（リモートへ勝手に反映しない）。
    mutationFn: (branches: string[]) => workspace.fanoutMerge(source ?? "", branches, false),
    onSuccess: () => {
      invalidateRepoQueries(qc, repoPath);
    },
    onError,
  });

  // source を切り替えて開き直した（または閉じた）ら、選択・プレビュー・実行結果を
  // 全部リセットする。古い source のプレビュー結果を新しい source に取り違えないため。
  useEffect(() => {
    setSelected(new Set());
    setConfirming(false);
    setFilterQuery("");
    setIncludeRemote(false);
    previewMutation.reset();
    fanoutMutation.reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, close]);

  // includeRemote が OFF ならローカルブランチのみ。ON でリモート追跡ブランチも候補に加える
  // （source 自身は除外）。リモートを選んでも「リモートへ直接反映」はせず、backend が一度
  // ローカルブランチ化してからマージする（＝勝手に push しない。hasRemoteSelected の注記参照）。
  const allTargets = useMemo(
    () =>
      (branchesQuery.data ?? []).filter(
        (b): b is Branch =>
          b.name !== source &&
          (b.kind === "localBranch" || (includeRemote && b.kind === "remoteBranch")),
      ),
    [branchesQuery.data, source, includeRemote],
  );

  // フィルタ文字列（部分一致・大小文字区別なし）で表示だけ絞り込む。選択状態（selected）は
  // 絞り込みの影響を受けない state のため、フィルタで隠れても選択は保持される。
  const targets = useMemo(
    () => filterBranchesByQuery(allTargets, filterQuery),
    [allTargets, filterQuery],
  );

  // 選択済みの中にリモートブランチが含まれるか（「一度ローカルに取得して作業」注記の表示判定）。
  const hasRemoteSelected = useMemo(() => {
    const remoteNames = new Set(
      allTargets.filter((b) => b.kind === "remoteBranch").map((b) => b.name),
    );
    for (const name of selected) {
      if (remoteNames.has(name)) return true;
    }
    return false;
  }, [allTargets, selected]);

  const preview = previewMutation.data;
  const eligibleTargets = useMemo(
    () => (preview ?? []).filter((p) => isExecutable(p.outcome)).map((p) => p.branch),
    [preview],
  );

  if (!open) return null;

  const toggleTarget = (name: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });

  const selectAll = () => setSelected(new Set(targets.map((b) => b.name)));
  const selectNone = () => setSelected(new Set());

  // 選択を変えたら古いプレビュー/実行結果は無効（選び直した対象に対する見込みではないため）。
  const invalidatePreview = () => {
    previewMutation.reset();
    fanoutMutation.reset();
    setConfirming(false);
  };

  const runFanout = () => {
    setConfirming(false);
    fanoutMutation.mutate(eligibleTargets);
  };

  const busy = previewMutation.isPending || fanoutMutation.isPending;

  return (
    <div className="modal modal-open" role="dialog">
      <div className="modal-box flex h-[80vh] max-h-[80vh] w-[46rem] max-w-[92vw] flex-col overflow-hidden">
        <div className="mb-2 flex shrink-0 items-center justify-between">
          <h3 className="text-base font-semibold">
            <span className="font-mono">{source}</span> {tr("fanoutMergeDialog.mergeIntoMultipleBranches")}
          </h3>
          <button
            type="button"
            className="btn btn-circle btn-xs btn-ghost"
            aria-label={tr("browseSpreadsheetView.close")}
            title={tr("errorDetailModal.closeEsc")}
            disabled={busy}
            onClick={close}
          >
            ✕
          </button>
        </div>

        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pr-1">
          {/* ── 対象選択 ── */}
          <section className="flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <h4 className="text-sm font-semibold">
                {tr("fanoutMergeDialog.selectMergeTargetBranch")}{selected.size}/{targets.length})
              </h4>
              <div className="flex gap-1">
                <button
                  type="button"
                  className="btn btn-xs btn-outline"
                  disabled={busy || targets.length === 0}
                  onClick={() => {
                    selectAll();
                    invalidatePreview();
                  }}
                >
                  {tr("fanoutMergeDialog.selectAll")}
                </button>
                <button
                  type="button"
                  className="btn btn-xs btn-outline"
                  disabled={busy || selected.size === 0}
                  onClick={() => {
                    selectNone();
                    invalidatePreview();
                  }}
                >
                  {tr("gitActivity.unstageAll")}
                </button>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <input
                type="text"
                className="input input-xs input-bordered flex-1"
                placeholder={tr("branchOpsModal.filterByBranchName")}
                value={filterQuery}
                disabled={busy}
                onChange={(e) => setFilterQuery(e.target.value)}
              />
              <label className="flex shrink-0 items-center gap-1 whitespace-nowrap text-xs">
                <input
                  type="checkbox"
                  className="checkbox checkbox-xs"
                  checked={includeRemote}
                  disabled={busy}
                  onChange={(e) => setIncludeRemote(e.target.checked)}
                />
                {tr("fanoutMergeDialog.includeRemoteBranches")}
              </label>
            </div>

            {hasRemoteSelected && (
              <p className="rounded-md border border-warning/50 bg-warning/10 p-2 text-xs">
                {tr("fanoutMergeDialog.remoteBranchesAreFetchedLocallyFirst")}
              </p>
            )}

            {branchesQuery.isLoading && <p className="text-xs opacity-60">{tr("rawFileEditorCard.loading")}</p>}
            {!branchesQuery.isLoading && targets.length === 0 && (
              <p className="text-xs opacity-60">
                {filterQuery
                  ? tr("branchOpsModal.noMatchingBranches")
                  : includeRemote
                    ? tr("fanoutMergeDialog.noOtherBranchesAvailable")
                    : tr("fanoutMergeDialog.thereAreNoOtherLocalBranches")}
              </p>
            )}

            <div className="max-h-40 overflow-y-auto rounded-md border border-base-300 p-1">
              {targets.map((b) => (
                <label
                  key={b.name}
                  className="flex items-center gap-2 rounded px-1.5 py-1 text-xs hover:bg-base-content/10"
                >
                  <input
                    type="checkbox"
                    className="checkbox checkbox-xs"
                    checked={selected.has(b.name)}
                    disabled={busy}
                    onChange={() => {
                      toggleTarget(b.name);
                      invalidatePreview();
                    }}
                  />
                  <span className="flex-1 truncate font-mono">{b.name}</span>
                  {b.kind === "remoteBranch" && (
                    <span className="badge badge-xs badge-ghost">remote</span>
                  )}
                </label>
              ))}
            </div>

            <div>
              <button
                type="button"
                className="btn btn-sm btn-outline"
                disabled={busy || selected.size === 0}
                onClick={() => previewMutation.mutate([...selected])}
              >
                {previewMutation.isPending && <span className="loading loading-spinner loading-xs" />}
                {tr("browseTextViewer.preview")}
              </button>
            </div>
          </section>

          {/* ── プレビュー結果 ── */}
          {preview && (
            <section className="flex flex-col gap-2">
              <h4 className="text-sm font-semibold">{tr("fanoutMergeDialog.previewResults")}</h4>
              <div className="overflow-x-auto rounded-md border border-base-300">
                <table className="table table-xs">
                  <thead>
                    <tr>
                      <th>{tr("terms.branch")}</th>
                      <th>{tr("fanoutMergeDialog.status")}</th>
                      <th>{tr("gitErrorBanner.details")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.map((p) => (
                      <PreviewRow key={p.branch} preview={p} />
                    ))}
                  </tbody>
                </table>
              </div>

              <p className="text-xs opacity-70">
                {tr("fanoutMergeDialog.targetsCleanFf")} {eligibleTargets.length} {tr("fanoutMergeDialog.itemsOnlyLatestAndConflictsAre")}
              </p>

              <p className="rounded-md border border-info/40 bg-info/10 p-2 text-xs">
                {tr("fanoutMergeDialog.mergesAffectLocalBranchesOnlyPush")}
              </p>

              {!confirming ? (
                <div>
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    disabled={busy || eligibleTargets.length === 0}
                    onClick={() => setConfirming(true)}
                  >
                    {tr("fanoutMergeDialog.runCleanFfOnly")}
                  </button>
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-2 rounded-md border border-warning/50 bg-warning/10 p-2 text-xs">
                  <span>
                    {eligibleTargets.length} {tr("fanoutMergeDialog.branchesWillBeUpdatedContinue")}
                  </span>
                  <button
                    type="button"
                    className="btn btn-xs btn-warning"
                    disabled={busy}
                    onClick={runFanout}
                  >
                    {fanoutMutation.isPending && (
                      <span className="loading loading-spinner loading-xs" />
                    )}
                    {tr("fanoutMergeDialog.run")}
                  </button>
                  <button
                    type="button"
                    className="btn btn-xs btn-ghost"
                    disabled={busy}
                    onClick={() => setConfirming(false)}
                  >
                    {tr("confirmDialog.cancel")}
                  </button>
                </div>
              )}
            </section>
          )}

          {/* ── 実行結果 ── */}
          {fanoutMutation.data && (
            <section className="flex flex-col gap-2">
              <h4 className="text-sm font-semibold">{tr("fanoutMergeDialog.executionResults")}</h4>
              <div className="overflow-x-auto rounded-md border border-base-300">
                <table className="table table-xs">
                  <thead>
                    <tr>
                      <th>{tr("terms.branch")}</th>
                      <th>{tr("fanoutMergeDialog.result")}</th>
                      <th></th>
                      <th>{tr("commitInfoDisplay.message")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {fanoutMutation.data.map((r) => (
                      <ResultRow key={r.branch} result={r} />
                    ))}
                  </tbody>
                </table>
              </div>
              {fanoutMutation.data.some((r) => r.outcome === "conflict" || r.outcome === "error") && (
                <p className="text-xs opacity-70">
                  {tr("fanoutMergeDialog.branchesWithConflictsOrErrorsWere")}
                </p>
              )}
            </section>
          )}
        </div>
      </div>
      <div className="modal-backdrop" onClick={busy ? undefined : close} />
    </div>
  );
}
