import { tr } from "../../lib/i18n";
import { useEffect } from "react";
import { Group, Panel, Separator, useDefaultLayout } from "react-resizable-panels";

import { useAppStore } from "../../store/app";
import { CommitGraphPanel } from "./CommitGraphPanel";
import { DetailPane } from "../detail/DetailPane";

// パネルサイズを localStorage に永続化するためのストレージ（App.tsx と同じパターン）。
const layoutStorage = typeof localStorage !== "undefined" ? localStorage : undefined;

/** このモーダル専用のグラフ／detail 分割レイアウト id。App.tsx の中央 Group
 * （LAYOUT_ID_CENTER）とは別の永続化キーにして、メイン画面の分割比率と混ざらないようにする。
 * 他ファイルを触らない制約のため layout.ts には追加せず、ここで直接定義する。 */
const LAYOUT_ID_BRANCH_HISTORY = "gitgui.layout.branchHistory.v1";

/**
 * 「このブランチの履歴を見る」モーダル。サイドバーのブランチ行（ローカル/リモート
 * どちらも）の右クリックメニューから開く。GraphModal と同じ近フルスクリーンパターン
 * （Escape / backdrop / ✕ で閉じる）だが、対象はストア全体の refFilterMode ではなく
 * 右クリックしたブランチ 1 本に固定する — CommitGraphPanel に
 * `refsOverride={[branchHistoryRef]}` を渡すことで `git log <branch>` 相当になり、
 * そのブランチの祖先が主系統として表示される（調査用途）。
 *
 * 本文は App.tsx の中央（グラフ／detail の縦分割）と同じパターンをミラーする:
 * 上段にグラフ（このブランチに固定）、下段に DetailPane。グラフでコミットをクリックすると
 * ストア全体の選択（selectedCommitId）が更新され、DetailPane はそれをそのまま読むので
 * 専用の配線なしにコミット情報／変更ファイル／diff が表示される。
 *
 * 開閉は fileHistoryPath と同じ「値の有無で表示判定」パターン（editFileOpen のような
 * 専用 boolean は持たない）。
 */
export function BranchHistoryModal() {
  const ref = useAppStore((s) => s.branchHistoryRef);
  const closeBranchHistory = useAppStore((s) => s.closeBranchHistory);

  const open = ref !== null;

  const vLayout = useDefaultLayout({
    id: LAYOUT_ID_BRANCH_HISTORY,
    panelIds: ["graph", "detail"],
    storage: layoutStorage,
  });

  // Escape で閉じる（モーダル表示中のみ）。
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeBranchHistory();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, closeBranchHistory]);

  if (!open || ref === null) return null;

  return (
    <div className="modal modal-open items-start" role="dialog">
      {/* 上寄せ(items-start)＋mt-[2.5rem]：タイトルバーの下と下端に約0.5rem ずつの細い余白。 */}
      <div className="modal-box flex mt-[2.5rem] h-[calc(100vh-3rem)] max-h-[calc(100vh-3rem)] w-[95vw] max-w-[95vw] flex-col overflow-hidden p-0">
        <div className="flex shrink-0 items-center justify-between border-b border-base-300 px-2 py-1 text-xs">
          <span className="min-w-0 flex-1 truncate opacity-80" title={ref}>
            {tr("branchHistoryModal.branchHistory")} {ref}
          </span>
          <button
            type="button"
            className="btn btn-circle btn-xs btn-neutral"
            aria-label={tr("browseSpreadsheetView.close")}
            title={tr("errorDetailModal.closeEsc")}
            onClick={closeBranchHistory}
          >
            ✕
          </button>
        </div>
        <Group
          orientation="vertical"
          defaultLayout={vLayout.defaultLayout}
          onLayoutChanged={vLayout.onLayoutChanged}
          className="min-h-0 flex-1"
        >
          <Panel id="graph" defaultSize={58} minSize={20} className="flex min-h-0 min-w-0 flex-col">
            <CommitGraphPanel refsOverride={[ref]} />
          </Panel>

          <Separator className="h-1 shrink-0 bg-base-300 transition-colors hover:bg-primary" />

          <Panel id="detail" defaultSize={42} minSize={15} className="flex min-h-0 min-w-0 flex-col">
            <DetailPane />
          </Panel>
        </Group>
      </div>
      <div className="modal-backdrop" onClick={closeBranchHistory} />
    </div>
  );
}
