import { tr } from "../../lib/i18n";
import { useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { workspace } from "../../services";
import type { Branch, BranchPushResult } from "../../domain/types";
import { isGitError } from "../../domain/errors";
import { useAppStore } from "../../store/app";
import { invalidateRepoQueries, useBranchesQuery } from "../hooks/queries";
import { filterBranchesByQuery } from "./FanoutMergeDialog";

/**
 * 「ブランチ操作」サーフェス（一括操作の入口）。
 *
 * 右クリックメニューから重い一括系（比較・まとめて最新・fan-out マージ）を追い出し、
 * ここに集約する。単一ブランチの操作は従来どおり右クリックで、複数ブランチをまたぐ
 * 操作はこのモーダルで、と役割を分ける。
 *
 * モードは 3 つ:
 *   - "menu":   操作一覧（既定）。
 *   - "ff":     複数ブランチをまとめて FF 更新するサブビュー。
 *   - "fanout": fan-out マージの source ブランチを選ぶ（選んだら既存ダイアログへ委譲）。
 */

/** 1 ブランチが「まとめて最新 (FF)」の対象になれるかの分類。純粋関数（テスト対象）。 */
export interface FfRowClass {
  /** チェックボックスを操作できるか（＝ FF 更新の候補にできるか）。 */
  selectable: boolean;
  /** 既定でチェックを入れるか（FF 可能かつ実際に behind のものだけ）。 */
  defaultChecked: boolean;
  /** selectable=false のときに表示するスキップ理由。null なら理由なし。 */
  reason: string | null;
}

/**
 * ローカルブランチ 1 本を FF 一括更新の観点で分類する。
 * - 現在の HEAD ブランチ: `git fetch remote b:b` は現在ブランチの ref へは書けないため不可
 *   （pull を使う）。
 * - ahead>0（分岐）: fast-forward-only では更新できないためスキップ。
 * - それ以外: FF 可能。behind>0 のときだけ既定でチェック（既に最新なら未チェック）。
 */
export function classifyFfBranch(b: Pick<Branch, "isHead" | "ahead" | "behind">): FfRowClass {
  const ahead = b.ahead ?? 0;
  const behind = b.behind ?? 0;
  if (b.isHead) {
    return { selectable: false, defaultChecked: false, reason: tr("branchOpsModal.usePullForTheCurrentBranch") };
  }
  if (ahead > 0) {
    return { selectable: false, defaultChecked: false, reason: tr("branchOpsModal.skippedBecauseOfAFork") };
  }
  return { selectable: true, defaultChecked: behind > 0, reason: null };
}

/** FF 一括実行の 1 ブランチぶんの結果。 */
interface FfResult {
  branch: string;
  ok: boolean;
  /** ok=false のときの短い理由。 */
  reason?: string;
}

/** ahead/behind バッジ（0 のものは出さない）。 */
function AheadBehindBadges({ ahead, behind }: { ahead?: number; behind?: number }) {
  const a = ahead ?? 0;
  const b = behind ?? 0;
  if (a === 0 && b === 0) return <span className="text-[0.65rem] opacity-50">{tr("branchDiffModal.latest")}</span>;
  return (
    <span className="flex shrink-0 items-center gap-1 font-mono text-[0.65rem]">
      {a > 0 && <span className="text-warning">↑{a}</span>}
      {b > 0 && <span className="text-info">↓{b}</span>}
    </span>
  );
}

export function BranchOpsModal() {
  const branchOpsOpen = useAppStore((s) => s.branchOpsOpen);
  const closeBranchOps = useAppStore((s) => s.closeBranchOps);
  const openBranchDiff = useAppStore((s) => s.openBranchDiff);
  const openFanout = useAppStore((s) => s.openFanout);
  const repoPath = useAppStore((s) => s.repoPath);
  const qc = useQueryClient();
  const branchesQuery = useBranchesQuery();

  const [mode, setMode] = useState<"menu" | "ff" | "fanout" | "push">("menu");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [running, setRunning] = useState(false);
  const [results, setResults] = useState<FfResult[] | null>(null);
  const [pushResults, setPushResults] = useState<BranchPushResult[] | null>(null);
  // fan-out の source 選択ステップの絞り込み文字列（ブランチが多いと選びにくいため）。
  const [sourceFilter, setSourceFilter] = useState("");
  // 「複数のブランチを最新にする」でリモート追跡ブランチも対象に含めるか（既定 OFF）。
  // ON のとき、選んだリモートブランチは対応するローカルへ FF-only で取り込む（切替なし）。
  const [ffIncludeRemote, setFfIncludeRemote] = useState(false);

  const localBranches = useMemo(
    () => (branchesQuery.data ?? []).filter((b) => b.kind === "localBranch"),
    [branchesQuery.data],
  );
  const remoteBranches = useMemo(
    () => (branchesQuery.data ?? []).filter((b) => b.kind === "remoteBranch"),
    [branchesQuery.data],
  );
  // FF 対象に出すリモート（includeRemote のときだけ）。名前で dispatch できるよう集合も持つ。
  const ffRemote = useMemo(
    () => (ffIncludeRemote ? remoteBranches : []),
    [ffIncludeRemote, remoteBranches],
  );

  // source 選択リストの表示用（絞り込み後）。選択は即 openFanout へ委譲するので状態は持たない。
  const filteredSources = useMemo(
    () => filterBranchesByQuery(localBranches, sourceFilter),
    [localBranches, sourceFilter],
  );

  // FF 一括の対象候補: upstream を持つローカルブランチのみ（追従先が無いと FF できない）。
  const ffCandidates = useMemo(
    () => localBranches.filter((b) => !!b.upstream),
    [localBranches],
  );

  // 閉じたら全部リセット（次に開いたときは操作一覧から）。
  useEffect(() => {
    if (!branchOpsOpen) {
      setMode("menu");
      setSelected(new Set());
      setResults(null);
      setPushResults(null);
      setRunning(false);
      setSourceFilter("");
      setFfIncludeRemote(false);
    }
  }, [branchOpsOpen]);

  useEffect(() => {
    if (!branchOpsOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !running) closeBranchOps();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [branchOpsOpen, running, closeBranchOps]);

  if (!branchOpsOpen) return null;

  const goCompare = () => {
    closeBranchOps();
    openBranchDiff();
  };

  const goFf = () => {
    // FF 可能かつ実際に behind のものだけを既定でチェックしておく。
    const defaults = new Set(
      ffCandidates.filter((b) => classifyFfBranch(b).defaultChecked).map((b) => b.name),
    );
    setSelected(defaults);
    setResults(null);
    setMode("ff");
  };

  const pickFanoutSource = (name: string) => {
    closeBranchOps();
    openFanout(name);
  };

  const toggle = (name: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });

  const runFf = async () => {
    // ローカル（upstream へ FF）と、選択されたリモート（ローカルへ取り込み）を両方集める。
    const localNames = ffCandidates
      .filter((b) => selected.has(b.name) && classifyFfBranch(b).selectable)
      .map((b) => b.name);
    const remoteNames = ffRemote.filter((b) => selected.has(b.name)).map((b) => b.name);
    setRunning(true);
    const res: FfResult[] = [];
    for (const name of localNames) {
      try {
        await workspace.updateBranch(name);
        res.push({ branch: name, ok: true });
      } catch (e) {
        res.push({
          branch: name,
          ok: false,
          reason: isGitError(e) ? e.message : e instanceof Error ? e.message : String(e),
        });
      }
    }
    for (const name of remoteNames) {
      try {
        // リモート追跡ブランチ → 対応するローカルへ FF-only 取り込み（切替なし）。
        await workspace.fetchRemoteToLocal(name);
        res.push({ branch: name, ok: true });
      } catch (e) {
        res.push({
          branch: name,
          ok: false,
          reason: isGitError(e) ? e.message : e instanceof Error ? e.message : String(e),
        });
      }
    }
    setResults(res);
    setRunning(false);
    // サイドバー/グラフを最新の ahead/behind に更新。
    invalidateRepoQueries(qc, repoPath);
  };

  const runPush = async () => {
    const names = localBranches.filter((branch) => selected.has(branch.name)).map((branch) => branch.name);
    setRunning(true);
    try {
      setPushResults(await workspace.pushBranches(names));
      invalidateRepoQueries(qc, repoPath);
    } finally {
      setRunning(false);
    }
  };

  const okCount = results?.filter((r) => r.ok).length ?? 0;
  const failResults = results?.filter((r) => !r.ok) ?? [];
  const checkedCount =
    ffCandidates.filter((b) => selected.has(b.name) && classifyFfBranch(b).selectable).length +
    ffRemote.filter((b) => selected.has(b.name)).length;
  const pushCheckedCount = localBranches.filter((branch) => selected.has(branch.name)).length;

  return (
    <div className="modal modal-open" role="dialog">
      <div className="modal-box flex max-h-[80vh] w-[34rem] max-w-[92vw] flex-col overflow-hidden">
        <div className="mb-2 flex shrink-0 items-center justify-between">
          <h3 className="text-base font-semibold">
            {tr("branchOpsModal.branchOperations")}
            {mode === "ff" && <span className="ml-2 text-sm opacity-60">{tr("branchOpsModal.updateAllToLatestFf")}</span>}
            {mode === "fanout" && (
              <span className="ml-2 text-sm opacity-60">{tr("branchOpsModal.selectTheMergeSourceBranch")}</span>
            )}
          </h3>
          <button
            type="button"
            className="btn btn-circle btn-xs btn-ghost"
            aria-label={tr("browseSpreadsheetView.close")}
            title={tr("errorDetailModal.closeEsc")}
            disabled={running}
            onClick={closeBranchOps}
          >
            ✕
          </button>
        </div>

        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pr-1">
          {/* ── 操作一覧 ── */}
          {mode === "menu" && (
            <>
              <section className="flex flex-col gap-1">
                <h4 className="px-1 text-[0.7rem] font-bold uppercase tracking-wider opacity-60">
                  {tr("branchOpsModal.twoBranches")}
                </h4>
                <button
                  type="button"
                  className="flex items-center gap-2 rounded-md px-3 py-2 text-left text-sm hover:bg-base-content/10"
                  onClick={goCompare}
                >
                  <span aria-hidden>⇄</span>
                  <span className="flex-1">{tr("branchOpsModal.compare")}</span>
                  <span className="text-xs opacity-50">{tr("branchOpsModal.selectTheComparisonSourceTargetIn")}</span>
                </button>
              </section>

              <section className="flex flex-col gap-1">
                <h4 className="px-1 text-[0.7rem] font-bold uppercase tracking-wider opacity-60">
                  {tr("branchOpsModal.multipleBranches")}
                </h4>
                <button
                  type="button"
                  className="flex items-center gap-2 rounded-md px-3 py-2 text-left text-sm hover:bg-base-content/10"
                  onClick={goFf}
                >
                  <span aria-hidden>⟳</span>
                  <span className="flex-1">{tr("branchOpsModal.updateToLatestFf")}</span>
                  <span className="text-xs opacity-50">{tr("branchOpsModal.fastForwardToUpstream")}</span>
                </button>
                <button
                  type="button"
                  className="flex items-center gap-2 rounded-md px-3 py-2 text-left text-sm hover:bg-base-content/10"
                  onClick={() => setMode("fanout")}
                >
                  <span aria-hidden>⤳</span>
                  <span className="flex-1">{tr("gitActivity.mergeIntoMultipleBranches")}</span>
                  <span className="text-xs opacity-50">{tr("branchOpsModal.mergeOneBranchIntoMultipleBranches")}</span>
                </button>
                <button
                  type="button"
                  className="flex items-center gap-2 rounded-md px-3 py-2 text-left text-sm hover:bg-base-content/10"
                  onClick={() => setMode("push")}
                >
                  <span aria-hidden>⇧</span>
                  <span className="flex-1">{tr("branchOpsModal.pushMultipleBranches")}</span>
                  <span className="text-xs opacity-50">{tr("branchOpsModal.pushTheSelectedLocalBranchTo")}</span>
                </button>
              </section>
            </>
          )}

          {/* ── fan-out の source 選択 ── */}
          {mode === "fanout" && (
            <section className="flex flex-col gap-2">
              <p className="px-1 text-xs opacity-70">
                {tr("branchOpsModal.chooseASourceBranchToMerge")}
              </p>
              {localBranches.length === 0 ? (
                <p className="px-1 text-xs opacity-60">{tr("branchOpsModal.thereAreNoLocalBranches")}</p>
              ) : (
                <>
                  <input
                    type="text"
                    className="input input-xs input-bordered w-full"
                    placeholder={tr("branchOpsModal.filterByBranchName")}
                    value={sourceFilter}
                    autoFocus
                    onChange={(e) => setSourceFilter(e.target.value)}
                  />
                  <div className="max-h-72 overflow-y-auto rounded-md border border-base-300 p-1">
                    {filteredSources.length === 0 ? (
                      <p className="px-1 py-2 text-xs opacity-60">
                        {tr("branchOpsModal.noMatchingBranches")}
                      </p>
                    ) : (
                      filteredSources.map((b) => (
                        <button
                          key={b.name}
                          type="button"
                          className="flex w-full items-center gap-2 rounded px-2 py-1 text-left text-xs hover:bg-base-content/10"
                          onClick={() => pickFanoutSource(b.name)}
                        >
                          <span aria-hidden className="opacity-50">
                            {b.isHead ? "◉" : "○"}
                          </span>
                          <span className="flex-1 truncate font-mono">{b.name}</span>
                        </button>
                      ))
                    )}
                  </div>
                </>
              )}
            </section>
          )}

          {/* ── まとめて最新 (FF) ── */}
          {mode === "push" && (
            <section className="flex flex-col gap-2">
              <p className="px-1 text-xs opacity-70">
                {tr("branchOpsModal.prioritizeEachBranchSUpstreamRemote")}
              </p>
              <div className="overflow-y-auto rounded-md border border-base-300 p-1">
                {localBranches.map((branch) => (
                  <label key={branch.name} className="flex items-center gap-2 rounded px-1.5 py-1 text-xs hover:bg-base-content/10">
                    <input
                      type="checkbox"
                      className="checkbox checkbox-xs"
                      checked={selected.has(branch.name)}
                      disabled={running || pushResults !== null}
                      onChange={() => toggle(branch.name)}
                    />
                    <span className="flex-1 truncate font-mono">{branch.name}</span>
                    {branch.upstream ? <span className="text-[0.65rem] opacity-50">{branch.upstream}</span> : <span className="text-[0.65rem] text-warning">origin</span>}
                  </label>
                ))}
              </div>
              {pushResults && (
                <div className="flex flex-col gap-1 rounded-md border border-base-300 bg-base-200/60 p-2 text-xs">
                  <span className="font-semibold">{pushResults.filter((result) => result.success).length} {tr("branchOpsModal.pushMain")} {pushResults.filter((result) => !result.success).length} {tr("branchOpsModal.failed")}</span>
                  {pushResults.filter((result) => !result.success).map((result) => (
                    <span key={result.branch} className="truncate" title={result.message}><code>{result.branch}</code>: {result.message}</span>
                  ))}
                </div>
              )}
            </section>
          )}

          {mode === "ff" && (
            <section className="flex flex-col gap-2">
              <p className="px-1 text-xs opacity-70">
                {tr("branchOpsModal.selectLocalBranchesThatCanFast")}
              </p>
              <label className="flex cursor-pointer items-center gap-2 px-1 text-xs">
                <input
                  type="checkbox"
                  className="checkbox checkbox-xs"
                  checked={ffIncludeRemote}
                  disabled={running || results !== null}
                  onChange={(e) => setFfIncludeRemote(e.target.checked)}
                />
                {tr("branchOpsModal.includeRemoteBranchesFetchLocallyDo")}
              </label>
              {ffCandidates.length === 0 && ffRemote.length === 0 ? (
                <p className="px-1 py-4 text-center text-sm opacity-60">
                  {tr("branchOpsModal.noTargetBranches")}
                </p>
              ) : (
                <>
                  <div className="overflow-y-auto rounded-md border border-base-300 p-1">
                    {ffCandidates.map((b) => {
                      const cls = classifyFfBranch(b);
                      return (
                        <label
                          key={b.name}
                          className={`flex items-center gap-2 rounded px-1.5 py-1 text-xs ${
                            cls.selectable ? "hover:bg-base-content/10" : "opacity-60"
                          }`}
                        >
                          <input
                            type="checkbox"
                            className="checkbox checkbox-xs"
                            checked={selected.has(b.name)}
                            disabled={!cls.selectable || running || results !== null}
                            onChange={() => toggle(b.name)}
                          />
                          <span className="flex-1 truncate font-mono">{b.name}</span>
                          <AheadBehindBadges ahead={b.ahead} behind={b.behind} />
                          {cls.reason && (
                            <span className="shrink-0 text-[0.65rem] text-warning/80">
                              {cls.reason}
                            </span>
                          )}
                        </label>
                      );
                    })}
                    {ffRemote.map((b) => (
                      <label
                        key={`r:${b.name}`}
                        className="flex items-center gap-2 rounded px-1.5 py-1 text-xs hover:bg-base-content/10"
                      >
                        <input
                          type="checkbox"
                          className="checkbox checkbox-xs"
                          checked={selected.has(b.name)}
                          disabled={running || results !== null}
                          onChange={() => toggle(b.name)}
                        />
                        <span className="flex-1 truncate font-mono">{b.name}</span>
                        <span className="badge badge-xs badge-ghost shrink-0">remote→local</span>
                      </label>
                    ))}
                  </div>

                  {/* 実行結果サマリー */}
                  {results && (
                    <div className="flex flex-col gap-1 rounded-md border border-base-300 bg-base-200/60 p-2 text-xs">
                      <span className="font-semibold">
                        {okCount} {tr("branchOpsModal.updatedTheBookToLatest")} {failResults.length} {tr("branchOpsModal.mainSkippedFailed")}
                      </span>
                      {failResults.length > 0 && (
                        <ul className="mt-1 flex flex-col gap-0.5">
                          {failResults.map((r) => (
                            <li key={r.branch} className="truncate opacity-80" title={r.reason}>
                              <span className="font-mono">{r.branch}</span>
                              {r.reason ? `: ${r.reason}` : ""}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}
                </>
              )}
            </section>
          )}
        </div>

        {/* ── フッターアクション ── */}
        <div className="mt-3 flex shrink-0 items-center justify-between gap-2">
          <div>
            {mode !== "menu" && (
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                disabled={running}
                onClick={() => {
                  setMode("menu");
                  setResults(null);
                  setPushResults(null);
                }}
              >
                {tr("branchOpsModal.back")}
              </button>
            )}
          </div>
          <div className="flex items-center gap-2">
            {mode === "ff" && (ffCandidates.length > 0 || ffRemote.length > 0) && !results && (
              <button
                type="button"
                className="btn btn-sm btn-primary"
                disabled={running || checkedCount === 0}
                onClick={runFf}
              >
                {running && <span className="loading loading-spinner loading-xs" />}
                {tr("branchOpsModal.run")}{checkedCount})
              </button>
            )}
            {mode === "ff" && results && (
              <button type="button" className="btn btn-sm btn-primary" onClick={closeBranchOps}>
                {tr("browseSpreadsheetView.close")}
              </button>
            )}
            {mode === "push" && !pushResults && (
              <button
                type="button"
                className="btn btn-sm btn-primary"
                disabled={running || pushCheckedCount === 0}
                onClick={runPush}
              >
                {running && <span className="loading loading-spinner loading-xs" />}
                Push ({pushCheckedCount})
              </button>
            )}
            {mode === "push" && pushResults && (
              <button type="button" className="btn btn-sm btn-primary" onClick={closeBranchOps}>
                {tr("browseSpreadsheetView.close")}
              </button>
            )}
          </div>
        </div>
      </div>
      <div className="modal-backdrop" onClick={running ? undefined : closeBranchOps} />
    </div>
  );
}
