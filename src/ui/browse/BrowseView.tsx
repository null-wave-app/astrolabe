import { tr } from "../../lib/i18n";
import { useRef, useState } from "react";
import { Group, Panel, Separator, useDefaultLayout } from "react-resizable-panels";

import { useAppStore } from "../../store/app";
import { LAYOUT_ID_BROWSE } from "../common/layout";
import { RevealButton } from "../common/RevealButton";
import { TreeExpandButtons } from "../common/TreeExpandButtons";
import { GitOpsToolbar } from "../common/GitOpsToolbar";
import { BrowseExplorer } from "./BrowseExplorer";
import { BrowseViewer } from "./BrowseViewer";
import { useBrowseFileSource, type BrowseFileSource } from "./browseFileSource";
import { useWorkspaceKind, useWorkspaceRoot } from "../../lib/workspaceKind";

const layoutStorage = typeof localStorage !== "undefined" ? localStorage : undefined;
const BROWSE_SCOPE_KEY = "gitgui.browse.scope";

/**
 * 閲覧モード（Browse / View mode）の中央エリア。左に作業ツリーの Explorer ツリー、右に
 * 選択ファイルの単一ビューア（テキスト=読み取り専用 Monaco / 表計算=グリッド / 画像=メディア）。
 * 分割幅は localStorage に永続化する（App.tsx の他レイアウトと同じ useDefaultLayout 方式）。
 *
 * 高さ伝播の規約は App.tsx と同じ: 各 Panel に flex-col を付け、子は flex-1 min-h-0 で埋める
 * （h-full は使わない）。これで Monaco / 仮想化グリッドが実ピクセル高さを得られる。
 */
export function BrowseView({
  active = true,
  busy = false,
  fileSource,
}: {
  active?: boolean;
  busy?: boolean;
  fileSource?: BrowseFileSource;
}) {
  const filterInput = useRef<HTMLInputElement>(null);
  const selectedPath = useAppStore((s) => s.browseSelectedPath);
  const workspaceRoot = useWorkspaceRoot();
  const workspaceKind = useWorkspaceKind();
  const resolvedFileSource = useBrowseFileSource(fileSource);
  const expandAllBrowseDirs = useAppStore((s) => s.expandAllBrowseDirs);
  const revealBrowseFile = useAppStore((s) => s.revealBrowseFile);
  const browseInclude = useAppStore((s) => s.browseInclude);
  const setBrowseInclude = useAppStore((s) => s.setBrowseInclude);
  const browseExclude = useAppStore((s) => s.browseExclude);
  const setBrowseExclude = useAppStore((s) => s.setBrowseExclude);
  const [gitOnly, setGitOnly] = useState(() => layoutStorage?.getItem(BROWSE_SCOPE_KEY) === "git");
  const isGitWorkspace = workspaceKind === "repo";
  const collapseAllBrowseDirs = useAppStore((s) => s.collapseAllBrowseDirs);
  const layout = useDefaultLayout({
    id: LAYOUT_ID_BROWSE,
    panelIds: ["explorer", "viewer"],
    storage: layoutStorage,
  });
  const onExplorerKeyDown = (event: React.KeyboardEvent) => {
    if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey ||
        event.nativeEvent.isComposing || event.key.toLowerCase() !== "f") return;
    if (!(event.target instanceof Element) ||
        !event.target.closest('[data-workspace-scope="explorer"]') ||
        document.querySelector("dialog[open], .modal.modal-open")) return;
    event.preventDefault();
    event.stopPropagation();
    filterInput.current?.focus();
    filterInput.current?.select();
  };

  return (
    <div className={`${active ? "flex" : "hidden"} min-h-0 min-w-0 flex-1 flex-col`}>
      {!busy && isGitWorkspace && <GitOpsToolbar />}
      {busy ? (
        <div className="flex min-h-0 flex-1 items-center justify-center" role="status" aria-live="polite">
          <span className="loading loading-spinner loading-sm mr-3" aria-hidden="true" />
          {tr("app.switchingRepositories")}
        </div>
      ) : active ? (
    <Group
      orientation="horizontal"
      defaultLayout={layout.defaultLayout}
      onLayoutChanged={layout.onLayoutChanged}
      className="min-h-0 flex-1"
    >
      <Panel id="explorer" onKeyDown={onExplorerKeyDown} defaultSize={26} minSize="120px" className="flex min-h-0 min-w-0 flex-col">
        <div className="flex shrink-0 items-center gap-1 border-b border-base-300 bg-base-300/40 px-2 py-1 text-[0.7rem] font-bold tracking-wide opacity-80">
          <span className="flex-1">{tr("terms.files")}</span>
          <RevealButton
            label={tr("browseView.revealOpenFile")}
            title={tr("browseView.showTheOpenFileExpandAncestors")}
            disabled={!workspaceRoot || !selectedPath}
            onClick={revealBrowseFile}
          />
          {/* 全展開/全折りたたみは共通コンポーネント（Staging の Unstaged/Staged と同じ見た目）。
              全展開は遅延ロードのため「全ノードを開き扱いにする」実装で、描画されたノードから
              順に子を読み込む（未読み込みを即座に列挙はしない）。 */}
          {isGitWorkspace && <button
            type="button"
            className={`btn btn-xs ${gitOnly ? "btn-primary" : "btn-ghost"}`}
            title={gitOnly ? tr("browseView.showingOnlyGitManagedAndUntracked") : tr("browseView.showingAllFilesInTheWorking")}
            onClick={() => {
              const next = !gitOnly;
              setGitOnly(next);
              layoutStorage?.setItem(BROWSE_SCOPE_KEY, next ? "git" : "all");
            }}
          >
            {gitOnly ? "Git" : tr("browseView.all")}
          </button>}
          <TreeExpandButtons
            onCollapseAll={collapseAllBrowseDirs}
            onExpandAll={expandAllBrowseDirs}
            disabled={!workspaceRoot}
          />
        </div>
        <div className="flex shrink-0 flex-col gap-1 border-b border-base-300 px-2 py-1">
          <input
            type="text"
            className="input input-xs input-bordered w-full"
            ref={filterInput}
            aria-keyshortcuts="Control+F"
            placeholder={tr("browseView.filterEGSrcTsx")}
            title={tr("browseView.separateTermsWithSpacesOrCommas")}
            value={browseInclude}
            onChange={(e) => setBrowseInclude(e.target.value)}
          />
          <input
            type="text"
            className="input input-xs input-bordered w-full"
            placeholder={tr("browseView.excludeEGNodeModulesMeta")}
            title={tr("browseView.specifyMultipleItemsSeparatedBySpaces")}
            value={browseExclude}
            onChange={(e) => setBrowseExclude(e.target.value)}
          />
        </div>
        <BrowseExplorer gitOnly={isGitWorkspace && gitOnly} fileSource={resolvedFileSource} />
      </Panel>

      <Separator className="w-1 shrink-0 bg-base-300 transition-colors hover:bg-primary" />

      <Panel id="viewer" data-workspace-scope="preview" role="region" aria-label={tr("browseTextViewer.preview")} tabIndex={-1} defaultSize={74} minSize="200px" className="flex min-h-0 min-w-0 flex-col">
        <BrowseViewer path={selectedPath} fileSource={resolvedFileSource} />
      </Panel>
    </Group>
      ) : null}
    </div>
  );
}
