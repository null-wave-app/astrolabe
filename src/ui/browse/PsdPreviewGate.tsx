import { tr } from "../../lib/i18n";
import { useState, type ReactNode } from "react";
import { useQueries } from "@tanstack/react-query";

import type { ContentRef } from "../../domain/diff";
import { shouldWarnBeforeOpeningLargeFile } from "../../lib/largeFilePrefs";
import { useAppStore } from "../../store/app";
import { ExternalViewerActions } from "./ExternalViewerActions";
import { browseQueryKey, gitBrowseFileSource, type BrowseFileSource } from "./browseFileSource";

const PSD_CONFIRMATION_THRESHOLD_MIB = 25;
const PSD_MAX_FILE_MIB = 128;

interface PsdPreviewFile {
  path: string;
  ref: ContentRef | null;
  label: string;
}

interface PsdPreviewGateProps {
  repoPath: string | null;
  files: PsdPreviewFile[];
  fileSource?: BrowseFileSource;
  children: ReactNode;
  /** Worktree PSD path, if one of the files may be opened externally. */
  externalPath?: string;
  onOpenInternal?: () => void;
  onOpenComposite?: () => void;
}

/** Mount the PSD decoder only after checking file sizes and obtaining any required approval. */
export function PsdPreviewGate(props: PsdPreviewGateProps) {
  const selectionKey = JSON.stringify([props.fileSource?.cacheKey, props.repoPath, props.files.map(({ path, ref }) => [path, ref])]);
  return <PsdPreviewGateSession key={selectionKey} {...props} />;
}

function PsdPreviewGateSession({
  repoPath,
  files,
  fileSource = gitBrowseFileSource,
  children,
  externalPath,
  onOpenInternal,
  onOpenComposite,
}: PsdPreviewGateProps) {
  const configuredThreshold = useAppStore((state) => state.largeFileSoftWarningThresholdMiB);
  const thresholdMiB = Math.min(configuredThreshold, PSD_CONFIRMATION_THRESHOLD_MIB);
  const [approvedSizes, setApprovedSizes] = useState<string | null>(null);
  const present = files.filter((file): file is PsdPreviewFile & { ref: ContentRef } => file.ref !== null);
  const queries = useQueries({
    queries: present.map(({ path, ref }) => ({
      queryKey: browseQueryKey(["fileSize", repoPath, path, ref], fileSource),
      queryFn: () => fileSource.fileSize(path, ref),
      enabled: Boolean(repoPath),
      refetchOnMount: "always" as const,
      retry: false,
    })),
  });

  if (queries.some((query) => query.isError)) {
    return (
      <div role="alert" className="flex min-h-0 flex-1 flex-col items-center justify-center-safe gap-2 overflow-auto p-4 text-center text-xs">
        <span className="text-error">{tr("psdPreviewGate.couldNotDetermineThePsdFile")}</span>
        <button type="button" className="btn btn-xs btn-ghost" onClick={() => {
          for (const query of queries) if (query.isError) void query.refetch();
        }}>{tr("browsePsdView.retry")}</button>
        {externalPath && <ExternalViewerActions repoPath={repoPath} path={externalPath} variant="split" internalDisabled />}
      </div>
    );
  }
  if (!repoPath || queries.some((query) => typeof query.data !== "number" || !query.isFetchedAfterMount)) {
    return <div className="flex flex-1 items-center justify-center text-xs opacity-60">{tr("browseTextViewer.checkingSize")}</div>;
  }

  const sizes = queries.map((query) => Number(query.data));
  const warningKey = JSON.stringify([thresholdMiB, sizes]);
  const aboveLimit = sizes.some((size) => size > PSD_MAX_FILE_MIB * 1024 * 1024);
  const needsConfirmation = sizes.some((size) => shouldWarnBeforeOpeningLargeFile(size, thresholdMiB));
  if (!aboveLimit && (!needsConfirmation || approvedSizes === warningKey)) return children;

  const approveInternal = () => {
    if (aboveLimit) return;
    setApprovedSizes(warningKey);
    onOpenInternal?.();
  };
  const approveComposite = onOpenComposite && !aboveLimit ? () => {
    if (aboveLimit) return;
    setApprovedSizes(warningKey);
    onOpenComposite();
  } : undefined;

  return (
    <div className="flex min-h-0 min-w-0 flex-1 overflow-auto p-4">
      <div className="m-auto flex min-w-0 max-w-md flex-col gap-3 rounded-md border border-warning/50 bg-warning/10 p-4 text-sm">
        <p className="font-semibold">{aboveLimit ? tr("psdPreviewGate.psdFileExceedsTheLoadingLimit") : tr("psdPreviewGate.openLargePsd")}</p>
        <ul className="space-y-1 text-xs">
          {present.map((file, index) => (
            <li key={index} className="break-all">
              {file.label} {file.path} ({(sizes[index] / 1024 / 1024).toFixed(1)} MiB)
            </li>
          ))}
        </ul>
        {aboveLimit ? (
          <p className="text-xs opacity-70">{tr("psdPreviewGate.theBuiltInPsdViewerLoading")} {PSD_MAX_FILE_MIB} {tr("psdPreviewGate.mib")}</p>
        ) : (
          <>
            <p className="text-xs opacity-70">{thresholdMiB} {tr("psdPreviewGate.mibOrLargerClickToStart")}</p>
          </>
        )}
        {externalPath ? (
          <ExternalViewerActions repoPath={repoPath} path={externalPath} variant="split"
            internalDisabled={aboveLimit} onOpenInternal={approveInternal} onOpenComposite={approveComposite} />
        ) : !aboveLimit ? (
          <button type="button" className="btn btn-sm btn-primary self-end" onClick={approveInternal}>
            {tr("externalViewerActions.openInBuiltInViewer")}
          </button>
        ) : null}
      </div>
    </div>
  );
}
