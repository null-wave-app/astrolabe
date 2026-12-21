import { tr } from "../../lib/i18n";
import { PreviewSlot } from "../plugins/ViewerSlot";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";

import type { ContentRef } from "../../domain/diff";
import { shouldWarnBeforeOpeningLargeFile } from "../../lib/largeFilePrefs";
import { routeDiffPath } from "../diff/diffRouting";
import { isSpreadsheet } from "../diff/spreadsheetKind";
import { useAppStore } from "../../store/app";
import { BrowseTextViewer, type BrowseTextViewerHandle } from "./BrowseTextViewer";
import { BrowseSpreadsheetView } from "./BrowseSpreadsheetView";
import { BrowsePsdView } from "./BrowsePsdView";
import { BrowseMediaView } from "./BrowseMediaView";
import { baseNameOf } from "./browsePaths";
import { ExternalViewerActions } from "./ExternalViewerActions";
import { browseQueryKey, useBrowseFileSource, type BrowseFileSource } from "./browseFileSource";
import { useWorkspaceRoot } from "../../lib/workspaceKind";

const WORKDIR: ContentRef = { kind: "workdir" };

// Keep worktree actions in the file header independently of preview type and status.
export function BrowseViewer({
  path,
  fileSource,
}: {
  path: string | null;
  fileSource?: BrowseFileSource;
}) {
  const repoPath = useWorkspaceRoot();
  const resolvedFileSource = useBrowseFileSource(fileSource);
  const thresholdMiB = useAppStore((state) => state.largeFileSoftWarningThresholdMiB);
  const openEditFile = useAppStore((state) => state.openEditFile);
  const textViewerRef = useRef<BrowseTextViewerHandle>(null);
  const [approval, setApproval] = useState<string | null>(null);
  const needsOoxmlPreflight = Boolean(path && isSpreadsheet(path));
  const sizeQuery = useQuery({
    queryKey: browseQueryKey(["fileSize", repoPath, path, WORKDIR], resolvedFileSource),
    queryFn: () => resolvedFileSource.fileSize(path as string, WORKDIR),
    enabled: Boolean(repoPath && path && needsOoxmlPreflight),
  });

  const approvalKey = JSON.stringify([resolvedFileSource.cacheKey, repoPath, path, thresholdMiB, sizeQuery.data]);
  useEffect(() => setApproval(null), [resolvedFileSource.cacheKey, repoPath, path, thresholdMiB]);

  if (!path) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center p-4 text-center text-xs opacity-60">
        {tr("browseViewer.chooseAFileInTheTree")}
        <br />
        {tr("browseViewer.orPressCtrlPToSearch")}
        <br />
        {tr("browseViewer.useCtrlShiftFToSearch")}
      </div>
    );
  }

  const kind = routeDiffPath(path);
  const isPsd = kind === "psd";
  const requiresConfirmation =
    needsOoxmlPreflight &&
    typeof sizeQuery.data === "number" &&
    shouldWarnBeforeOpeningLargeFile(sizeQuery.data, thresholdMiB) &&
    approval !== approvalKey;

  let viewer: ReactNode;
  if (needsOoxmlPreflight && sizeQuery.isLoading) {
    viewer = <div className="flex flex-1 items-center justify-center text-xs opacity-60">{tr("browseTextViewer.checkingSize")}</div>;
  } else if (needsOoxmlPreflight && sizeQuery.isError) {
    viewer = (
      <div className="flex flex-1 items-center justify-center p-4">
        <div className="flex max-w-md flex-col gap-3 rounded-md border border-warning/50 bg-warning/10 p-4 text-sm">
          <p className="font-semibold">{tr("browseViewer.couldNotDetermineFileSize")}</p>
          <p className="text-xs opacity-70">{tr("browseViewer.loadingInTheBuiltInViewer")}</p>
        </div>
      </div>
    );
  } else if (requiresConfirmation) {
    const sizeMiB = (sizeQuery.data as number) / 1024 / 1024;
    viewer = (
      <div className="flex flex-1 items-center justify-center p-4">
        <div className="flex max-w-md flex-col gap-3 rounded-md border border-warning/50 bg-warning/10 p-4 text-sm">
          <p className="font-semibold">{tr("browseViewer.openLargeFile")}</p>
          <p className="text-xs opacity-70">
            {tr("browseViewer.sizeWarning", sizeMiB.toFixed(1), thresholdMiB)}
          </p>
          <p className="break-all font-mono text-xs opacity-60">{path}</p>
          <div className="flex flex-wrap justify-end gap-2">
            <button
              type="button"
              className="btn btn-sm btn-primary"
              onClick={() => setApproval(approvalKey)}
            >
              {tr("browseViewer.openInInternalViewer")}
            </button>
          </div>
        </div>
      </div>
    );
  } else if (isPsd && repoPath) {
    viewer = <BrowsePsdView key={path} repoPath={repoPath} path={path} fileSource={resolvedFileSource} />;
  } else if (kind === "spreadsheet") {
    viewer = <BrowseSpreadsheetView key={path} path={path} fileSource={resolvedFileSource} />;
  } else if (kind === "media") {
    viewer = <BrowseMediaView key={path} path={path} fileSource={resolvedFileSource} />;
  } else {
    viewer = <BrowseTextViewer key={path} ref={textViewerRef} path={path} fileSource={resolvedFileSource} />;
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {/* ファイルパスのヘッダ（末尾セグメントを強調、フルパスを title に）。 */}
      <div className="flex shrink-0 flex-wrap items-start justify-between gap-2 border-b border-base-300 bg-base-200 px-2 py-1 text-xs">
        <div className="flex min-w-0 flex-1 items-center gap-2" title={path}>
          <span className="min-w-0 truncate font-medium">{baseNameOf(path)}</span>
          <span className="truncate opacity-50">{path}</span>
        </div>
        <div className="ml-auto flex min-w-0 max-w-full items-start gap-1">
          {!isPsd && <ExternalViewerActions key={JSON.stringify([repoPath, path])} repoPath={repoPath} path={path} compact />}
          {!isPsd && kind !== "media" && (
            <button type="button" className="btn btn-xs btn-primary shrink-0" title={tr("browseViewer.editThisFile")}
              onClick={() => openEditFile(path, textViewerRef.current?.getSelection())}>
              {tr("browseViewer.edit")}
            </button>
          )}
        </div>
      </div>

      <PreviewSlot path={path} source={resolvedFileSource}>{viewer}</PreviewSlot>
    </div>
  );
}
