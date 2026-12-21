import { tr } from "../../lib/i18n";
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { workspace } from "../../services";
import { useAppStore } from "../../store/app";
import type { CommitSearchInput } from "../../lib/commitSearch";
import { filterPaths } from "./fuzzyPath";

interface CommitSearchModalProps {
  open: boolean;
  /** 現在の入力（ドラフト）。所有者は CommitGraphPanel で、モーダルの開閉では
   * リセットされない（＝閉じても条件が残る）。 */
  input: CommitSearchInput;
  /** 入力を差し替える。呼び出し側は updater を受け取り setState にそのまま渡せる。 */
  onChange: (next: CommitSearchInput) => void;
  /** 閉じる（Escape / 背景クリック / 閉じるボタン）。入力は保持したまま閉じる。 */
  onClose: () => void;
  /** 全条件をクリア（EMPTY に戻す）。 */
  onClear: () => void;
  /** 別ブランチ履歴を見ている（BranchHistory override）ときの対象 ref。指定時はパス候補を
   *  作業ツリー（git ls-files）ではなくこの ref のツリー（git ls-tree）から取得し、その
   *  ブランチにしか無いファイルも候補に出す。通常ビューでは undefined（＝作業ツリー）。 */
  overrideRef?: string;
}

const FUZZY_LIMIT = 50;

/**
 * グラフヘッダーの 🔍 ボタンから開くコミット検索モーダル（daisyUI modal）。
 *
 * 入力状態は親（CommitGraphPanel）が所有するため、このコンポーネントは open=false
 * でも親側に条件が残り、再オープンで前回条件と結果がそのまま復元される。背景クリック
 * でも条件は消さない（誤操作で条件が飛ぶのを防ぐ）。
 *
 * パス欄は workspace.listFiles()（追跡ファイル一覧、リポジトリ単位で 1 回だけ取得）を
 * クライアント側で fuzzy 照合し、ドロップダウン候補を出す（fuzzyPath.ts）。候補選択で
 * パス欄が埋まるが、自由入力（ワイルドカード等）もそのまま許可する。
 */
export function CommitSearchModal({ open, input, onChange, onClose, onClear, overrideRef }: CommitSearchModalProps) {
  const repoPath = useAppStore((s) => s.repoPath);
  const [pathFocused, setPathFocused] = useState(false);

  // パス候補の元になるファイル一覧。通常ビューは作業ツリー（listFiles()）、別ブランチ履歴の
  // override ビューではその ref のツリー（listFiles(overrideRef)）から取得する。override を
  // query key に含めてビューごとにキャッシュを分ける。
  const filesQuery = useQuery({
    queryKey: ["listFiles", repoPath, overrideRef ?? null],
    queryFn: () => workspace.listFiles(overrideRef),
    enabled: open && repoPath !== null,
    staleTime: 5 * 60_000,
  });
  const files = filesQuery.data;

  const pathMatches = useMemo(
    () => (files ? filterPaths(input.path, files, FUZZY_LIMIT) : []),
    [files, input.path],
  );
  // ドロップダウンは「フォーカス中 かつ 候補あり」で表示。空クエリでも先頭候補を
  // 出す（filterPaths が空クエリで先頭 N 件を返す）ので、フォーカスした瞬間に一覧が出る。
  const showPathDropdown = pathFocused && pathMatches.length > 0;

  // Escape で閉じる（入力は保持）。
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        // パス候補が開いているときは、まず候補を閉じる（モーダルは閉じない）。
        if (pathFocused) {
          setPathFocused(false);
          return;
        }
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose, pathFocused]);

  // blur を setTimeout で遅らせて、候補クリック（onMouseDown）が先に走るようにする。
  const blurTimer = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (blurTimer.current !== null) window.clearTimeout(blurTimer.current);
    },
    [],
  );

  if (!open) return null;

  const set = (patch: Partial<CommitSearchInput>) => onChange({ ...input, ...patch });

  return (
    <div className="modal modal-open" role="dialog" aria-label={tr("commitSearchModal.commitSearch")}>
      <div className="modal-box flex w-[34rem] max-w-[94vw] flex-col gap-3">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-semibold">{tr("commitSearchModal.commitSearch")}</h3>
          <div className="flex items-center gap-2">
            <button
              type="button"
              className="btn btn-xs btn-outline"
              onClick={onClear}
            >
              {tr("branchDiffModal.clear")}
            </button>
            <button
              type="button"
              className="btn btn-circle btn-xs btn-ghost"
              aria-label={tr("browseSpreadsheetView.close")}
              title={tr("browseSpreadsheetView.close")}
              onClick={onClose}
            >
              ✕
            </button>
          </div>
        </div>

        {/* メッセージ / 作者：使用頻度が低いので 1 行に横並びにして省スペース化（期間と同じ並べ方）。 */}
        <div className="flex gap-2">
          <label className="flex flex-1 flex-col gap-1 text-sm">
            {tr("commitInfoDisplay.message")}
            <input
              type="text"
              autoFocus
              className="input input-sm input-bordered min-w-0"
              placeholder={tr("commitSearchModal.wordsInMessageGrep")}
              value={input.message}
              onChange={(e) => set({ message: e.target.value })}
            />
          </label>
          <label className="flex flex-1 flex-col gap-1 text-sm">
            {tr("commitInfoDisplay.author")}
            <input
              type="text"
              className="input input-sm input-bordered min-w-0"
              placeholder={tr("commitSearchModal.nameEmail")}
              value={input.author}
              onChange={(e) => set({ author: e.target.value })}
            />
          </label>
        </div>

        {/* 期間 since / until */}
        <div className="flex flex-col gap-1 text-sm">
          <span>{tr("commitSearchModal.period")}</span>
          <div className="flex items-center gap-2">
            <input
              type="text"
              className="input input-sm input-bordered min-w-0 flex-1"
              placeholder={tr("commitSearchModal.startEG20240101")}
              aria-label={tr("commitSearchModal.startDate")}
              value={input.since}
              onChange={(e) => set({ since: e.target.value })}
            />
            <span className="opacity-60">〜</span>
            <input
              type="text"
              className="input input-sm input-bordered min-w-0 flex-1"
              placeholder={tr("commitSearchModal.endEG20241231")}
              aria-label={tr("commitSearchModal.endOfPeriod")}
              value={input.until}
              onChange={(e) => set({ until: e.target.value })}
            />
          </div>
        </div>

        {/* パス（fuzzy ファインダー） + リネーム追従 */}
        <div className="flex flex-col gap-1 text-sm">
          <span>{tr("settingsModal.path")}</span>
          <div className="flex items-center gap-3">
            <div className="relative min-w-0 flex-1">
              <input
                type="text"
                className="input input-sm input-bordered w-full"
                placeholder={tr("commitSearchModal.fileOrFolderPathTypeTo")}
                aria-label={tr("stagingView.filterByPath2")}
                value={input.path}
                onChange={(e) => set({ path: e.target.value })}
                onFocus={() => setPathFocused(true)}
                onBlur={() => {
                  blurTimer.current = window.setTimeout(() => setPathFocused(false), 120);
                }}
              />
              {showPathDropdown && (
                <ul className="menu menu-sm absolute left-0 right-0 top-full z-20 mt-1 max-h-64 flex-nowrap overflow-y-auto rounded-box border border-base-300 bg-base-100 shadow-lg">
                  {pathMatches.map((p) => (
                    <li key={p}>
                      <button
                        type="button"
                        className="block w-full truncate text-left font-mono text-xs"
                        title={p}
                        // onMouseDown（onClick より前・blur より前）で確定する。
                        onMouseDown={(e) => {
                          e.preventDefault();
                          set({ path: p });
                          setPathFocused(false);
                        }}
                      >
                        {p}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <label className="flex shrink-0 items-center gap-1.5" title={tr("commitSearchModal.trackASinglePathRenameGit")}>
              <input
                type="checkbox"
                className="checkbox checkbox-xs"
                checked={input.follow}
                onChange={(e) => set({ follow: e.target.checked })}
              />
              {tr("commitSearchModal.followRenames")}
            </label>
          </div>
          {filesQuery.isError && (
            <span className="text-xs text-error/80">{tr("commitSearchModal.couldNotLoadFileListYou")}</span>
          )}
        </div>

        {/* 内容で探す（pickaxe） + モード切替 */}
        <div className="flex flex-col gap-1 text-sm">
          <span>{tr("commitSearchModal.searchByContent")}</span>
          <div className="flex items-center gap-2">
            <input
              type="text"
              className="input input-sm input-bordered min-w-0 flex-1"
              placeholder={tr("commitSearchModal.wordsAppearingChangedInDiffsPickaxe")}
              aria-label={tr("commitSearchModal.searchByContent")}
              value={input.pickaxe}
              onChange={(e) => set({ pickaxe: e.target.value })}
            />
            <div className="join shrink-0">
              <button
                type="button"
                className={`btn btn-sm join-item ${
                  input.pickaxeMode === "addRemove" ? "btn-active btn-primary" : ""
                }`}
                title={tr("commitSearchModal.findCommitsThatAddedOrRemoved")}
                aria-pressed={input.pickaxeMode === "addRemove"}
                onClick={() => set({ pickaxeMode: "addRemove" })}
              >
                {tr("commitSearchModal.addDelete")}
              </button>
              <button
                type="button"
                className={`btn btn-sm join-item ${
                  input.pickaxeMode === "modify" ? "btn-active btn-primary" : ""
                }`}
                title={tr("commitSearchModal.allCommitsTouchingTheWordIncluding")}
                aria-pressed={input.pickaxeMode === "modify"}
                onClick={() => set({ pickaxeMode: "modify" })}
              >
                {tr("terms.changes")}
              </button>
            </div>
          </div>
        </div>

        {/* 修飾子（footer）: 正規表現。メッセージ/作者/内容（pickaxe）の各検索語を
            拡張正規表現(-E) / --pickaxe-regex 扱いにする。単独では絞り込みにならない。 */}
        <div className="flex items-center gap-2 border-t border-base-300 pt-2 text-sm">
          <label
            className="flex items-center gap-1.5"
            title={tr("commitSearchModal.useExtendedRegexForMessageAuthor")}
          >
            <input
              type="checkbox"
              className="checkbox checkbox-xs"
              checked={input.regex}
              onChange={(e) => set({ regex: e.target.checked })}
            />
            {tr("commitSearchModal.regularExpression")}
          </label>
        </div>
      </div>
      {/* 背景クリックでも条件は消さず、閉じるだけ。 */}
      <div className="modal-backdrop" onClick={onClose} />
    </div>
  );
}
