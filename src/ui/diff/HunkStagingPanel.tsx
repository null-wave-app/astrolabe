import { tr } from "../../lib/i18n";
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { workspace } from "../../services";
import type { DiffHunk, DiffLine, FileDiff } from "../../domain/diff";
import { useAppStore } from "../../store/app";
import { useGitErrorHandler } from "../hooks/useGitError";
import { invalidateRepoQueries } from "../hooks/queries";
import { DEFAULT_DIFF_OPTIONS } from "./diffTarget";
import { buildHunkPatch, buildLinesPatch } from "./hunkPatch";
import { hunkFirstChangedNewLine } from "./hunkGlyphs";
import { getHunkPanelCollapsed, setHunkPanelCollapsed } from "../../lib/hunkPanelCollapsed";

/**
 * Monaco の modified エディタのグリフマージンに置く hunk ステージ用マーカーの情報。
 * `line` = マーカーを置く modified 側 1-based 行番号、`run` = その hunk をステージ
 * （unstaged 時）/ アンステージ（staged 時）する。DiffSurfaceView が受け取り、
 * グリフのクリックを対応する `run` に結びつける。
 */
export interface HunkGutterInfo {
  markers: { line: number; run: () => void }[];
}

/** hunk 一覧の 1 行分の見出し（"@@ -a,b +c,d @@"）。 */
function hunkSummary(hunk: DiffHunk): string {
  return `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`;
}

/** DiffLine 1 行分の表示用プレフィックスと Tailwind クラス。 */
function lineDisplay(line: DiffLine): { prefix: string; className: string } {
  if (line.kind === "add") return { prefix: "+", className: "text-success" };
  if (line.kind === "del") return { prefix: "-", className: "text-error" };
  return { prefix: " ", className: "opacity-50" };
}

/**
 * hunk 単位ステージング（git add -p 相当）のツールバー下ストリップ。
 * Monaco の DiffEditor は全文差分をまとめて描画するため、hunk ごとのインライン
 * ボタンを差し込むのは難しい。代わりにここでは hunk 一覧を独立したパネルとして出し、
 * 各行に [ステージ]/[破棄]（unstaged）または [アンステージ]（staged）ボタンを並べる。
 *
 * ファイル全体の Stage/Unstage/Discard は引き続き StagingView のファイル行から行える
 * （この機能は「もっと細かい粒度が欲しい時の追加手段」であり、既存の全体操作を置き換えない）。
 *
 * commit-to-commit の差分・追加/削除まるごとのファイル・バイナリ・巨大ファイル(omitted)
 * では git apply 用のパッチ組み立てが素直に効かない/意味がないため、対象外として何も描画しない。
 */
export function HunkStagingPanel({
  path,
  onRevealHunk,
  onHunkGutterChange,
}: {
  path: string | undefined;
  onRevealHunk?: (hunk: DiffHunk) => void;
  /** グリフマージン用の hunk マーカー情報を親（DiffSurfaceView）へ通知する。対象外は null。 */
  onHunkGutterChange?: (info: HunkGutterInfo | null) => void;
}) {
  const repoPath = useAppStore((s) => s.repoPath);
  const ignoreWhitespace = useAppStore((s) => s.ignoreWhitespace);
  const selectedFileSource = useAppStore((s) => s.selectedFileSource);
  const qc = useQueryClient();
  const onError = useGitErrorHandler();

  const sourceKind = selectedFileSource?.kind;
  // 作業ツリー(unstaged/staged)の差分のみ対象。commit / conflicted はここでは扱わない。
  const isWorkdirTarget = sourceKind === "staged" || sourceKind === "unstaged";
  const staged = sourceKind === "staged";

  const hunkDiffQuery = useQuery({
    queryKey: ["diff", "hunks", repoPath, staged, path, ignoreWhitespace],
    queryFn: ({ signal }) =>
      workspace.diff({
        source: { kind: "workdir", staged },
        path,
        options: {
          ...DEFAULT_DIFF_OPTIONS,
          whitespace: ignoreWhitespace ? "trim" : "none",
        },
      }, signal),
    enabled: Boolean(repoPath && path && isWorkdirTarget),
  });

  // 行単位ステージング用の UI 状態: hunk index → 展開中かどうか / 選択済み行 index。
  // 行単位ステージングは「unstaged の変更行を選んで index にステージする」方向のみ対応
  // （アンステージの行単位版は未対応。buildLinePatch のコメント参照）。ファイル/表示対象が
  // 変わったら選択・展開状態は破棄する（hunk index の意味が変わるため）。
  const [expandedHunks, setExpandedHunks] = useState<Set<number>>(new Set());
  const [selectedLines, setSelectedLines] = useState<Map<number, Set<number>>>(new Map());
  // hunk 一覧が多いと code view を押しやるので、パネルごと畳めるようにする。
  // 既定は「畳む」(localStorage 永続) — 開くとコードが数行しか見えない不満への回避。
  const [panelCollapsed, setPanelCollapsed] = useState(getHunkPanelCollapsed);
  const toggleCollapsed = () =>
    setPanelCollapsed((v) => setHunkPanelCollapsed(!v));

  useEffect(() => {
    setExpandedHunks(new Set());
    setSelectedLines(new Map());
  }, [repoPath, path, staged, ignoreWhitespace]);

  // invalidateRepoQueries が status/log 等に加えて diff/fileContent も invalidate する
  // （古い FileDiff が残ると後続の hunk 操作が古いパッチを当てて失敗するため）。
  // 適用後は hunk の行 index の対応関係が変わりうるので、行選択もあわせてクリアする。
  const invalidateAfter = () => {
    invalidateRepoQueries(qc, repoPath);
    setSelectedLines(new Map());
  };

  const applyMutation = useMutation({
    mutationFn: (args: { patch: string; cached: boolean; reverse: boolean }) =>
      workspace.applyPatch(args.patch, { cached: args.cached, reverse: args.reverse }),
    onSuccess: invalidateAfter,
    onError,
  });

  // ファイル全体の Stage / Discard。既存の StagingView のファイル行と同じ git 呼び出し
  //（workspace.stage / workspace.discard）を hunk パネルの操作群からも押せるようにする。
  const stageFileMutation = useMutation({
    mutationFn: () => workspace.stage(path ? [path] : []),
    onSuccess: () => invalidateRepoQueries(qc, repoPath),
    onError,
  });
  const discardFileMutation = useMutation({
    mutationFn: () => workspace.discard(path ? [path] : []),
    onSuccess: () => invalidateRepoQueries(qc, repoPath),
    onError,
  });

  const busy =
    applyMutation.isPending || stageFileMutation.isPending || discardFileMutation.isPending;

  // Monaco の glyph margin 用に「各 hunk の最初の変更行 → その hunk をステージ/アンステージ」を
  // 親へ通知する。パネルの list とは独立の追加操作口（クリックで直接ステージ）。対象外なら null。
  // 既存の buildHunkPatch / applyMutation をそのまま再利用する（git 呼び出しは増やさない）。
  const gutterData = hunkDiffQuery.data;
  useEffect(() => {
    if (!onHunkGutterChange) return;
    const fd = gutterData?.[0];
    const applicable =
      isWorkdirTarget &&
      Boolean(path) &&
      Boolean(fd) &&
      !fd!.isBinary &&
      !fd!.omitted &&
      fd!.status !== "added" &&
      fd!.status !== "deleted" &&
      fd!.hunks.length > 0;
    if (!applicable || !fd) {
      onHunkGutterChange(null);
      return;
    }
    const markers = fd.hunks.map((hunk) => ({
      line: hunkFirstChangedNewLine(hunk),
      run: () => {
        if (busy) return;
        // unstaged → index にステージ、staged → index からアンステージ（reverse）。
        const patch = buildHunkPatch(fd, hunk);
        applyMutation.mutate({ patch, cached: true, reverse: staged });
      },
    }));
    onHunkGutterChange({ markers });
    return () => onHunkGutterChange(null);
  }, [gutterData, isWorkdirTarget, path, staged, busy, applyMutation, onHunkGutterChange]);

  if (!isWorkdirTarget || !path) return null;

  const fileDiff: FileDiff | undefined = hunkDiffQuery.data?.[0];
  if (!fileDiff) return null;
  // バイナリ / 取得スキップ / ファイル全体の追加・削除は対象外（隠す）。
  if (fileDiff.isBinary || fileDiff.omitted) return null;
  if (fileDiff.status === "added" || fileDiff.status === "deleted") return null;
  if (fileDiff.hunks.length === 0) return null;

  const runHunk = (hunk: DiffHunk, cached: boolean, reverse: boolean) => {
    const patch = buildHunkPatch(fileDiff, hunk);
    applyMutation.mutate({ patch, cached, reverse });
  };

  const toggleExpanded = (hunkIndex: number) => {
    setExpandedHunks((prev) => {
      const next = new Set(prev);
      if (next.has(hunkIndex)) next.delete(hunkIndex);
      else next.add(hunkIndex);
      return next;
    });
  };

  const toggleLine = (hunkIndex: number, lineIndex: number) => {
    setSelectedLines((prev) => {
      const next = new Map(prev);
      const current = new Set(next.get(hunkIndex) ?? []);
      if (current.has(lineIndex)) current.delete(lineIndex);
      else current.add(lineIndex);
      next.set(hunkIndex, current);
      return next;
    });
  };

  // 全 hunk にまたがってチェックされた行をまとめて 1 パッチで index にステージする。
  const totalSelected = [...selectedLines.values()].reduce((n, s) => n + s.size, 0);
  const runSelectedLines = () => {
    const selections = fileDiff.hunks.map((hunk, i) => ({
      hunk,
      keys: selectedLines.get(i) ?? new Set<number>(),
    }));
    const patch = buildLinesPatch(fileDiff, selections);
    if (!patch) return;
    applyMutation.mutate({ patch, cached: true, reverse: false });
  };

  return (
    // パネル全体は最大 60vh まで伸び、超過分は下の hunk 一覧が内部スクロールする。
    // （以前は max-h-64=16rem に固定で、3 行超の hunk を開くと窮屈だった。）
    <div className="flex max-h-[60vh] shrink-0 flex-col border-b border-base-300 bg-base-200/40 text-xs">
      {/* 見出し + 操作群（常時表示・スクロールしない）。多数 hunk でも操作群を見失わない。 */}
      <div className="flex shrink-0 items-center gap-1 px-2 py-1">
        <button
          type="button"
          className="shrink-0 font-mono opacity-60 hover:opacity-100"
          title={panelCollapsed ? tr("hunkStagingPanel.showHunks") : tr("hunkStagingPanel.collapseTheHunkListToSee")}
          aria-expanded={!panelCollapsed}
          onClick={toggleCollapsed}
        >
          {panelCollapsed ? "▸" : "▾"}
        </button>
        <span className="min-w-0 flex-1 truncate opacity-60">
          {tr("hunkStagingPanel.hunkLevelStaging")}{fileDiff.hunks.length}）
        </span>
        {/* [選択行をステージ] [ステージ] [破棄]: unstaged ファイルのファイル単位操作群。
            「選択行をステージ」= チェックした行のみ index へ（従来の applyPatch 経路）、
            「ステージ / 破棄」= ファイル全体（StagingView と同じ workspace.stage/discard）。 */}
        {!staged && (
          <div className="join shrink-0">
            <button
              type="button"
              className="join-item btn btn-xs btn-ghost border border-base-300"
              title={tr("hunkStagingPanel.stageOnlyCheckedLines")}
              disabled={busy || totalSelected === 0}
              onClick={runSelectedLines}
            >
              {tr("hunkStagingPanel.stageSelectedLines")}{totalSelected > 0 ? `（${totalSelected}）` : ""}
            </button>
            <button
              type="button"
              className="join-item btn btn-xs btn-ghost border border-base-300"
              title={tr("hunkStagingPanel.stageEntireFile")}
              disabled={busy}
              onClick={() => stageFileMutation.mutate()}
            >
              {tr("terms.staging")}
            </button>
            <button
              type="button"
              className="join-item btn btn-xs btn-ghost border border-error text-error"
              title={tr("hunkStagingPanel.discardAllChangesToThisFile")}
              disabled={busy}
              onClick={() => discardFileMutation.mutate()}
            >
              {tr("hunkStagingPanel.discard")}
            </button>
          </div>
        )}
      </div>

      {!panelCollapsed && (
        // 展開時でも最大 35vh に抑え、hunk が多くてもコード表示を潰さない。あふれは内部スクロール。
        <div className="flex max-h-[35vh] min-h-0 flex-col gap-1 overflow-y-auto px-2 pb-1">
          {fileDiff.hunks.map((hunk, i) => {
            const isExpanded = expandedHunks.has(i);
            return (
              <div
                key={`${hunk.oldStart}-${hunk.newStart}-${i}`}
                // shrink-0: パネルが max-h-[60vh] で頭打ちになったとき、flex の既定
                // (flex-shrink:1) だと各 hunk が縮められ、中の行リスト(overflow-y-auto)が
                // 潰れて内部スクロールバーだけの窮屈な箱になっていた。縮ませず自然高で並べ、
                // あふれたら外側の一覧(下) がまとめてスクロールする。
                className="flex shrink-0 flex-col gap-1 rounded bg-base-100 px-2 py-1"
              >
                <div className="flex items-center gap-2">
                  {/* 行単位ステージングは unstaged の diff でのみ提供する（staged 側は未対応）。 */}
                  {!staged && (
                    <button
                      type="button"
                      className="shrink-0 font-mono opacity-60 hover:opacity-100"
                      title={isExpanded ? tr("hunkStagingPanel.closeLineList") : tr("hunkStagingPanel.selectLinesAndUseStageSelected")}
                      onClick={() => toggleExpanded(i)}
                    >
                      {isExpanded ? "▾" : "▸"}
                    </button>
                  )}
                  <button
                    type="button"
                    className="min-w-0 flex-1 truncate text-left font-mono opacity-80 hover:opacity-100"
                    title={tr("hunkStagingPanel.scrollToThisHunk")}
                    onClick={() => onRevealHunk?.(hunk)}
                  >
                    {hunkSummary(hunk)}
                  </button>
                  {staged ? (
                    <button
                      type="button"
                      className="btn btn-xs btn-ghost border border-base-300"
                      disabled={busy}
                      onClick={() => runHunk(hunk, true, true)}
                    >
                      {tr("hunkStagingPanel.unstage")}
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="btn btn-xs btn-ghost border border-base-300"
                        disabled={busy}
                        onClick={() => runHunk(hunk, true, false)}
                      >
                        {tr("terms.staging")}
                      </button>
                      <button
                        type="button"
                        className="btn btn-xs btn-ghost border border-error text-error"
                        disabled={busy}
                        onClick={() => runHunk(hunk, false, true)}
                      >
                        {tr("hunkStagingPanel.discard")}
                      </button>
                    </>
                  )}
                </div>
                {!staged && isExpanded && (
                  // 高さは内容ぶん可変（shrink-0 で縮ませない＝3 行程度の hunk は素直に全部見える）。
                  // 巨大 hunk 1 個がパネルを占有しないよう 60vh で頭打ちにし、それを超えたときだけ
                  // この領域が内部スクロールする。
                  <div className="flex max-h-[60vh] shrink-0 flex-col gap-0.5 overflow-y-auto border-t border-base-300 pt-1 pl-5">
                    {hunk.lines.map((line, lineIndex) => {
                      const { prefix, className } = lineDisplay(line);
                      const selectable = line.kind !== "context";
                      const checked = selectedLines.get(i)?.has(lineIndex) ?? false;
                      return (
                        <label
                          key={lineIndex}
                          className={`flex items-center gap-1.5 whitespace-pre font-mono ${className} ${
                            selectable ? "cursor-pointer" : "opacity-40"
                          }`}
                        >
                          {selectable ? (
                            <input
                              type="checkbox"
                              className="checkbox checkbox-xs"
                              checked={checked}
                              onChange={() => toggleLine(i, lineIndex)}
                            />
                          ) : (
                            <span className="inline-block w-3.5" />
                          )}
                          <span className="truncate">
                            {prefix}
                            {line.content}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
