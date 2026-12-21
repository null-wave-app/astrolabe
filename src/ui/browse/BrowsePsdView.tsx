import { tr } from "../../lib/i18n";
import { ResetViewportButton } from "../common/ResetViewportButton";
import { useMemo, useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";

import type { ContentRef } from "../../domain/diff";
import { isGitError } from "../../domain/errors";
import { useImagePanZoom } from "../common/useImagePanZoom";
import { PsdLayerPanel } from "./PsdLayerPanel";
import { PsdPreviewGate } from "./PsdPreviewGate";
import { ExternalViewerActions } from "./ExternalViewerActions";
import { browseQueryKey, gitBrowseFileSource, type BrowseFileSource } from "./browseFileSource";
import {
  parsePsdBuffer,
  parsePsdComposite,
  type PsdDocument,
} from "./psdViewer";

const WORKDIR: ContentRef = { kind: "workdir" };
const CHECKERBOARD: React.CSSProperties = {
  backgroundColor: "#808080",
  backgroundImage:
    "linear-gradient(45deg, rgba(0,0,0,0.18) 25%, transparent 25%)," +
    "linear-gradient(-45deg, rgba(0,0,0,0.18) 25%, transparent 25%)," +
    "linear-gradient(45deg, transparent 75%, rgba(0,0,0,0.18) 75%)," +
    "linear-gradient(-45deg, transparent 75%, rgba(0,0,0,0.18) 75%)",
  backgroundSize: "16px 16px",
  backgroundPosition: "0 0, 0 8px, 8px -8px, -8px 0",
};

export interface BrowsePsdViewProps {
  repoPath: string | null;
  path: string;
  fileSource?: BrowseFileSource;
}

function PsdPreview({ previewUrl, document }: { previewUrl: string; document: Pick<PsdDocument, "width" | "height"> }) {
  const panZoom = useImagePanZoom();
  return (
    <div
      className="relative flex min-h-0 min-w-0 flex-1 items-center justify-center overflow-hidden p-2"
      style={{ ...CHECKERBOARD, ...panZoom.viewportStyle }}
      {...panZoom.handlers}
    >
      <ResetViewportButton viewport={panZoom} />
      <img
        src={previewUrl}
        alt={tr("browsePsdView.psdCompositeImagePx", document.width, document.height)}
        className="max-h-full max-w-full object-contain"
        draggable={false}
        style={panZoom.transformStyle}
      />
    </div>
  );
}

function PsdHelp() {
  return (
    <details className="shrink-0 border-t border-base-300 px-2 py-1 text-[10px] opacity-75">
      <summary className="cursor-pointer select-none">{tr("browsePsdView.previewLimits")}</summary>
      <ul className="mt-1 list-disc space-y-0.5 pl-4">
        <li>{tr("browsePsdView.thisViewIsReadOnlyLayer")}</li>
        <li>{tr("browsePsdView.theInitialViewIsThePsd")}</li>
        <li>{tr("browsePsdView.psdsOf25MibOrMore")}</li>
      </ul>
    </details>
  );
}

export function BrowsePsdView({ repoPath, path, fileSource = gitBrowseFileSource }: BrowsePsdViewProps) {
  const [compositeOnly, setCompositeOnly] = useState(false);
  useEffect(() => setCompositeOnly(false), [fileSource.cacheKey, repoPath, path]);
  return (
    <PsdPreviewGate repoPath={repoPath} externalPath={path}
      fileSource={fileSource}
      onOpenInternal={() => setCompositeOnly(false)}
      onOpenComposite={() => setCompositeOnly(true)} files={[{ path, ref: WORKDIR, label: tr("terms.files") }]}>
      <LoadedBrowsePsdView repoPath={repoPath} path={path} fileSource={fileSource}
        compositeOnly={compositeOnly} setCompositeOnly={setCompositeOnly} />
    </PsdPreviewGate>
  );
}

function LoadedBrowsePsdView({ repoPath, path, fileSource = gitBrowseFileSource, compositeOnly, setCompositeOnly }: BrowsePsdViewProps & {
  compositeOnly: boolean;
  setCompositeOnly: (value: boolean) => void;
}) {
  const query = useQuery({
    queryKey: browseQueryKey(["psdDocument", repoPath, path, WORKDIR], fileSource),
    queryFn: async () => parsePsdBuffer(await fileSource.filePsdBytes(path, WORKDIR)),
    enabled: Boolean(repoPath && path && !compositeOnly),
    gcTime: 15_000,
    retry: false,
  });
  const compositeQuery = useQuery({
    queryKey: browseQueryKey(["psdComposite", repoPath, path, WORKDIR], fileSource),
    queryFn: async () => parsePsdComposite(await fileSource.filePsdBytes(path, WORKDIR)),
    enabled: Boolean(repoPath && path && compositeOnly),
    gcTime: 15_000,
    retry: false,
  });
  const document = query.data;
  const [hiddenOverrides, setHiddenOverrides] = useState<Map<string, boolean>>(new Map());
  useEffect(() => setHiddenOverrides(new Map()), [document]);
  const composedPreview = useMemo(
    () => {
      if (!document || hiddenOverrides.size === 0) return { url: document?.previewUrl ?? "", error: null };
      try {
        return { url: document.compose(hiddenOverrides), error: null };
      } catch (error) {
        return {
          url: document.previewUrl,
          error: error instanceof Error ? error.message : tr("browsePsdView.couldNotRecompositeTheLayerDisplay"),
        };
      }
    },
    [document, hiddenOverrides],
  );

  const activeQuery = compositeOnly ? compositeQuery : query;
  if (activeQuery.isLoading) {
    return <div className="flex flex-1 items-center justify-center text-xs opacity-60">{tr("browsePsdView.parsingPsd")}</div>;
  }
  if (compositeOnly && compositeQuery.data && !compositeQuery.isError) {
    const preview = compositeQuery.data;
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex items-center justify-between gap-2 border-b border-base-300 px-2 py-1 text-xs">
          <span>{tr("browsePsdView.compositeOnly")}</span>
          <ExternalViewerActions repoPath={repoPath} path={path} compact />
          <button type="button" className="btn btn-xs btn-ghost" onClick={() => setCompositeOnly(false)}>
            {tr("browsePsdView.returnToLayerView")}
          </button>
        </div>
        <PsdPreview key={JSON.stringify([fileSource.cacheKey, repoPath, path])} document={preview} previewUrl={preview.previewUrl} />
      </div>
    );
  }
  if (activeQuery.isError || !document || compositeOnly) {
    const error = activeQuery.error;
    const errorMessage = isGitError(error) || error instanceof Error ? error.message : tr("browsePsdView.failedToLoadPsd");
    return (
      <div className="flex flex-1 items-center justify-center p-4">
        <div className="flex max-w-lg flex-col gap-3 rounded-md border border-warning/50 bg-warning/10 p-4 text-sm">
          <p className="font-semibold">{compositeOnly ? tr("browsePsdView.cannotDisplayThePsdComposite") : tr("browsePsdView.cannotDisplayPsdLayersInThe")}</p>
          <p className="break-words text-xs opacity-75">{errorMessage}</p>
          <div className="flex flex-wrap justify-end gap-2">
            <ExternalViewerActions repoPath={repoPath} path={path} compact />
            <button type="button" className="btn btn-sm btn-ghost" disabled={!repoPath || activeQuery.isFetching}
              onClick={() => void activeQuery.refetch()}>{tr("browsePsdView.retry")}</button>
            {!compositeOnly && error && !isGitError(error) && (
              <button type="button" className="btn btn-sm btn-primary" onClick={() => setCompositeOnly(true)}>
                {tr("browsePsdView.openInBuiltInViewerComposite")}
              </button>
            )}
            {compositeOnly && (
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => setCompositeOnly(false)}>
                {tr("browsePsdView.returnToLayerView")}
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  const toggleLayer = (id: string, hidden: boolean, originalHidden: boolean) => {
    setHiddenOverrides((current) => {
      const next = new Map(current);
      if (hidden === originalHidden) next.delete(id);
      else next.set(id, hidden);
      return next;
    });
  };
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-base-300 px-2 py-1 text-[10px]">
        <span>{document.width} × {document.height} px</span>
        <span>{document.bitsPerChannel} bit / {document.colorMode}</span>
        <span>{tr("browsePsdView.layer")} {document.layerCount}</span>
        <span className="opacity-60">{tr("browsePsdView.total")} {document.aggregateLayerPixels.toLocaleString()} px</span>
        {hiddenOverrides.size > 0 && (
          <button type="button" className="btn btn-xs btn-ghost ml-auto" onClick={() => setHiddenOverrides(new Map())}>
            {tr("browsePsdView.resetLayerVisibility")}
          </button>
        )}
        <ExternalViewerActions repoPath={repoPath} path={path} compact />
      </div>
      {composedPreview.error && (
        <div className="shrink-0 bg-warning/10 px-2 py-1 text-[10px] text-warning" role="status">
          {tr("browsePsdView.theLayerVisibilityCouldNotBe")}{composedPreview.error}
        </div>
      )}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col lg:flex-row">
        <PsdPreview key={JSON.stringify([fileSource.cacheKey, repoPath, path])} document={document} previewUrl={composedPreview.url} />
        <aside className="flex max-h-56 min-h-0 shrink-0 flex-col border-t border-base-300 bg-base-200 lg:max-h-none lg:w-72 lg:border-l lg:border-t-0">
          <PsdLayerPanel
            title={tr("browsePsdView.layersReadOnly")}
            layers={document.layers}
            visibility={hiddenOverrides}
            onToggleVisibility={toggleLayer}
            getThumbnail={document.getLayerThumbnail}
          />
        </aside>
      </div>
      <PsdHelp />
    </div>
  );
}
