import { tr } from "../../lib/i18n";
import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";

import type { ContentRef } from "../../domain/diff";
import { isGitError } from "../../domain/errors";
import { workspace } from "../../services";
import { useAppStore } from "../../store/app";
import {
  comparePsdMetadata,
  parsePsdBuffer,
  parsePsdComposite,
  type PsdDocument,
  type PsdLayerComparison,
  type PsdLayerInfo,
  type PsdMetadata,
} from "../browse/psdViewer";
import { PsdPreviewGate } from "../browse/PsdPreviewGate";
import { ExternalViewerActions } from "../browse/ExternalViewerActions";
import { isolatePsdLayer, LayerThumbnail } from "../browse/PsdLayerPanel";
import type { DiffTarget } from "./diffTarget";
import { MediaCompareBody } from "./MediaDiffView";

function usePsdSide(repoPath: string | null, path: string, ref: ContentRef | null, compositeOnly: boolean) {
  return useQuery<PsdDocument>({
    queryKey: ["psdDiffSide", repoPath, path, ref],
    enabled: Boolean(repoPath && ref && !compositeOnly),
    queryFn: async () => {
      if (!ref) throw new Error(tr("psdDiffView.noPsdVersionsSpecifiedForComparison"));
      return parsePsdBuffer(await workspace.filePsdBytes(path, ref));
    },
    gcTime: 15_000,
    retry: false,
  });
}

function usePsdCompositeSide(repoPath: string | null, path: string, ref: ContentRef | null, cachedUrl?: string) {
  const query = useQuery({
    queryKey: ["psdComposite", repoPath, path, ref],
    enabled: Boolean(repoPath && ref && !cachedUrl),
    queryFn: async () => {
      if (!ref) throw new Error(tr("psdDiffView.noPsdVersionsSpecifiedForComparison"));
      return parsePsdComposite(await workspace.filePsdBytes(path, ref));
    },
    gcTime: 15_000,
    retry: false,
  });
  return {
    present: Boolean(ref),
    loading: !cachedUrl && query.isLoading,
    url: cachedUrl ?? query.data?.previewUrl ?? null,
    error: !cachedUrl && query.isError ? errorMessage(query.error) : null,
  };
}

function PsdCompositeComparison({ target, repoPath, beforeUrl, afterUrl }: {
  target: DiffTarget;
  repoPath: string | null;
  beforeUrl?: string;
  afterUrl?: string;
}) {
  const original = usePsdCompositeSide(repoPath, target.originalPath, target.originalRef, beforeUrl);
  const modified = usePsdCompositeSide(repoPath, target.modifiedPath, target.modifiedRef, afterUrl);
  return (
    <>
      {(original.error || modified.error) && (
        <div role="alert" className="flex shrink-0 flex-wrap items-center gap-2 border-b border-base-300 px-2 py-1 text-xs">
          {original.error && <span>{tr("psdDiffView.before")} {original.error}</span>}
          {modified.error && <span>{tr("psdDiffView.after")} {modified.error}</span>}
        </div>
      )}
      <MediaCompareBody kind="image" original={original} modified={modified} />
    </>
  );
}

const CHANGE_LABEL = { added: tr("status.added"), removed: tr("status.deleted"), changed: tr("status.modified"), unchanged: tr("branchDiffModal.noChanges") } as const;
const CHANGE_COLOR = { added: "text-success", removed: "text-error", changed: "text-warning", unchanged: "opacity-60" } as const;

type Values = readonly [name: string, before: string, after: string];

function layerValues(before?: PsdLayerInfo, after?: PsdLayerInfo): Values[] {
  function values(layer?: PsdLayerInfo): string[] {
    if (!layer) return Array<string>(9).fill("—");
    return [
      layer.sourceId == null ? tr("mediaDiffView.none") : String(layer.sourceId),
      layer.name,
      layer.hidden ? tr("psdDiffView.hidden") : tr("psdDiffView.show"),
      layer.blendMode,
      `${Math.round(layer.opacity * 100)}%`,
      `${layer.left}, ${layer.top} / ${layer.width} × ${layer.height}`,
      layer.hasMask || layer.hasRealMask || layer.hasVectorMask ? tr("psdDiffView.yes") : tr("mediaDiffView.none"),
      layer.adjustmentType ?? tr("mediaDiffView.none"),
      layer.id.split(".").map((index) => Number(index) + 1).join(" › "),
    ];
  }
  const labels = [tr("psdDiffView.layerId"), tr("sshSettingsTab.name"), tr("psdDiffView.visibility"), tr("psdDiffView.blendMode"), tr("psdDiffView.opacity"), tr("psdDiffView.positionAndDimensions"), tr("psdLayerPanel.mask"), tr("psdLayerPanel.adjustmentLayer"), tr("psdDiffView.stackingOrder")];
  const previous = values(before);
  const next = values(after);
  return labels.map((label, index) => [label, previous[index], next[index]]);
}

function documentValues(before?: PsdMetadata, after?: PsdMetadata): Values[] {
  const value = (document: PsdMetadata | undefined, format: (metadata: PsdMetadata) => string) =>
    document ? format(document) : "—";
  const properties: Array<[string, (metadata: PsdMetadata) => string]> = [
    [tr("psdDiffView.imageSize"), (metadata: PsdMetadata) => `${metadata.width} × ${metadata.height} px`],
    [tr("psdDiffView.colorMode"), (metadata: PsdMetadata) => metadata.colorMode],
    [tr("psdDiffView.bitDepth"), (metadata: PsdMetadata) => `${metadata.bitsPerChannel} bit`],
    [tr("psdDiffView.layerCount"), (metadata: PsdMetadata) => String(metadata.layerCount)],
  ];
  return properties.map(([label, format]) => [label, value(before, format), value(after, format)]);
}

function MetadataTable({ rows, full }: { rows: Values[]; full: boolean }) {
  const shown = full ? rows : rows.filter(([, before, after]) => before !== after);
  if (shown.length === 0) return <p className="text-xs opacity-60">{tr("psdDiffView.noMetadataDifferences")}</p>;
  return (
    <table className="table table-xs table-fixed">
      <thead><tr><th scope="col">{tr("psdDiffView.item")}</th><th scope="col">{tr("htmlPreviewView.before")}</th><th scope="col">{tr("htmlPreviewView.after")}</th></tr></thead>
      <tbody>
        {shown.map(([label, before, after]) => (
          <tr key={label}>
            <th scope="row">{label}</th>
            <td className={`break-words ${before !== after ? "bg-error/10" : ""}`}>{before}</td>
            <td className={`break-words ${before !== after ? "bg-success/10" : ""}`}>{after}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function changeRowKey(change: PsdLayerComparison) { return change.kind + ":" + change.key; }

function isVisible(layer: PsdLayerInfo | undefined, visibility: ReadonlyMap<string, boolean>) {
  return Boolean(layer && !(visibility.get(layer.id) ?? layer.hidden));
}

function setLayerVisibility(
  current: ReadonlyMap<string, boolean>,
  layer: PsdLayerInfo | undefined,
  hidden: boolean,
) {
  if (!layer) return current;
  const next = new Map(current);
  if (hidden === layer.hidden) next.delete(layer.id);
  else next.set(layer.id, hidden);
  return next;
}

function composeSide(
  document: PsdDocument | undefined,
  visibility: ReadonlyMap<string, boolean>,
  solo: PsdLayerComparison | null,
  version: "before" | "after",
) {
  const selected = solo?.[version];
  if (!document || (solo && !selected)) return { url: null, error: null };
  try {
    const overrides = selected ? isolatePsdLayer(document.layers, selected.id, visibility) : visibility;
    return { url: overrides.size > 0 ? document.compose(overrides) : document.previewUrl, error: null };
  } catch (error) {
    return {
      url: document.previewUrl,
      error: error instanceof Error ? error.message : tr("browsePsdView.couldNotRecompositeTheLayerDisplay"),
    };
  }
}

function errorMessage(error: unknown): string {
  return isGitError(error) || error instanceof Error ? error.message : tr("psdDiffView.couldNotLoadPsd");
}

export function PsdDiffView({ target }: { target: DiffTarget }) {
  const repoPath = useAppStore((state) => state.repoPath);
  const [compositeOnly, setCompositeOnly] = useState(false);
  const externalPath = target.modifiedRef?.kind === "workdir" ? target.modifiedPath : undefined;
  useEffect(() => setCompositeOnly(false), [
    repoPath,
    target.originalPath,
    target.modifiedPath,
    JSON.stringify(target.originalRef),
    JSON.stringify(target.modifiedRef),
  ]);
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <PsdPreviewGate repoPath={repoPath} externalPath={externalPath}
        onOpenInternal={() => setCompositeOnly(false)} onOpenComposite={() => setCompositeOnly(true)} files={[
        { path: target.originalPath, ref: target.originalRef, label: tr("htmlPreviewView.before") },
        { path: target.modifiedPath, ref: target.modifiedRef, label: tr("htmlPreviewView.after") },
      ]}>
        <LoadedPsdDiffView target={target} repoPath={repoPath} externalPath={externalPath}
          compositeOnly={compositeOnly} setCompositeOnly={setCompositeOnly} />
      </PsdPreviewGate>
    </div>
  );
}

function LoadedPsdDiffView({ target, repoPath, externalPath, compositeOnly, setCompositeOnly }: {
  target: DiffTarget;
  repoPath: string | null;
  externalPath?: string;
  compositeOnly: boolean;
  setCompositeOnly: (value: boolean) => void;
}) {
  const full = useAppStore((state) => state.diffContentMode === "full");
  const [view, setView] = useState<"image" | "metadata">("image");
  const [metadataKey, setMetadataKey] = useState<string | null>(null);
  const original = usePsdSide(repoPath, target.originalPath, target.originalRef, compositeOnly);
  const modified = usePsdSide(repoPath, target.modifiedPath, target.modifiedRef, compositeOnly);
  const [originalVisibility, setOriginalVisibility] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [modifiedVisibility, setModifiedVisibility] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [soloKey, setSoloKey] = useState<string | null>(null);
  useEffect(() => {
    setOriginalVisibility(new Map());
    setModifiedVisibility(new Map());
    setSoloKey(null);
    setMetadataKey(null);
  }, [original.data, modified.data]);

  const loading = original.isLoading || modified.isLoading;
  const failed = original.isError || modified.isError;
  const comparison = useMemo(
    () => loading || failed ? null : comparePsdMetadata(original.data ?? null, modified.data ?? null),
    [loading, failed, original.data, modified.data],
  );
  const imageChanges = useMemo(() => comparison?.layerChanges.filter((change) =>
    change.kind !== "changed" || change.fields.some((field) => field !== "sourceId")) ?? [], [comparison]);
  const metadataChanges = useMemo(() => comparison?.layerChanges.filter((change) =>
    change.kind !== "changed"
      || change.fields.some((field) => field !== "pixels")
      || layerValues(change.before, change.after).some(([, before, after]) => before !== after)
  ) ?? [], [comparison]);
  const changes = view === "metadata" ? metadataChanges : imageChanges;
  const rows = full ? comparison?.allLayers ?? [] : changes;
  const visibleChangeKeys = useMemo(() => new Set(changes.map(changeRowKey)), [changes]);
  const solo = comparison?.allLayers.find((change) => changeRowKey(change) === soloKey) ?? null;
  const metadataLayer = rows.find((change) => changeRowKey(change) === metadataKey) ?? rows[0];
  const originalPreview = useMemo(
    () => composeSide(original.data, originalVisibility, solo, "before"),
    [original.data, originalVisibility, solo],
  );
  const modifiedPreview = useMemo(
    () => composeSide(modified.data, modifiedVisibility, solo, "after"),
    [modified.data, modifiedVisibility, solo],
  );

  if (compositeOnly) {
    return (
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-base-300 px-2 py-1 text-xs">
          <span>{tr("psdDiffView.compareCompositesOnly")}</span>
          {externalPath && <ExternalViewerActions repoPath={repoPath} path={externalPath} compact />}
          <button type="button" className="btn btn-xs btn-ghost" onClick={() => setCompositeOnly(false)}>
            {tr("psdDiffView.returnToLayerComparison")}
          </button>
        </div>
        <PsdCompositeComparison target={target} repoPath={repoPath}
          beforeUrl={original.data?.previewUrl} afterUrl={modified.data?.previewUrl} />
      </div>
    );
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {externalPath && (
        <div className="flex shrink-0 justify-end border-b border-base-300 px-2 py-1">
          <ExternalViewerActions key={JSON.stringify([repoPath, externalPath])} repoPath={repoPath} path={externalPath} compact />
        </div>
      )}
      {failed && (
        <div role="alert" className="flex shrink-0 flex-wrap items-center gap-2 border-b border-base-300 px-2 py-1 text-xs">
          {original.isError && <span>{tr("psdDiffView.before")} {errorMessage(original.error)}</span>}
          {modified.isError && <span>{tr("psdDiffView.after")} {errorMessage(modified.error)}</span>}
          {((original.isError && !isGitError(original.error)) || (modified.isError && !isGitError(modified.error))) && (
            <button type="button" className="btn btn-xs btn-primary" onClick={() => setCompositeOnly(true)}>
              {tr("psdDiffView.compareCompositesOnly")}
            </button>
          )}
        </div>
      )}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col lg:flex-row">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {view === "metadata" && (
            <div className="min-h-0 flex-1 space-y-4 overflow-auto p-3">
              {!loading && !failed && (
                <>
                  <section>
                    <h3 className="mb-2 text-xs font-semibold">{tr("psdDiffView.document")}</h3>
                    <MetadataTable rows={documentValues(original.data, modified.data)} full={full} />
                  </section>
                  {metadataLayer && (
                    <section>
                      <h3 className="mb-2 text-xs font-semibold">{metadataLayer.after?.name ?? metadataLayer.before?.name}</h3>
                      <MetadataTable rows={layerValues(metadataLayer.before, metadataLayer.after)} full={full} />
                    </section>
                  )}
                </>
              )}
            </div>
          )}
          <div className={view === "image" ? "flex min-h-0 min-w-0 flex-1 flex-col" : "hidden"}>
            <MediaCompareBody
              viewportKey={JSON.stringify([repoPath, target.originalPath, target.originalRef, target.modifiedPath, target.modifiedRef])}
              kind="image"
              original={{ present: Boolean(target.originalRef) && (!solo || Boolean(solo.before)), loading: original.isLoading, url: originalPreview.url }}
              modified={{ present: Boolean(target.modifiedRef) && (!solo || Boolean(solo.after)), loading: modified.isLoading, url: modifiedPreview.url }}
            />
          </div>
        </div>
        <aside className="flex max-h-56 min-h-0 shrink-0 flex-col border-t border-base-300 bg-base-200 lg:max-h-none lg:w-72 lg:border-l lg:border-t-0">
          {view === "image" && (originalPreview.error || modifiedPreview.error) && (
            <div className="shrink-0 border-b border-base-300 bg-warning/10 px-2 py-1 text-[10px] text-warning" role="status">
              {tr("browsePsdView.theLayerVisibilityCouldNotBe")}{originalPreview.error || modifiedPreview.error}
            </div>
          )}
          <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-base-300 px-2 py-1 text-xs">
            <h3 className="min-w-0 flex-1 truncate font-semibold">{full ? tr("psdDiffView.allLayers") : tr("psdDiffView.layerChanges")}</h3>
            <div className="join shrink-0" role="group" aria-label={tr("psdDiffView.psdComparisonView")}>
              {([["image", tr("psdDiffView.image", imageChanges.length)], ["metadata", tr("psdDiffView.metadata", metadataChanges.length)]] as const).map(([value, label]) => (
                <button key={value} type="button" aria-pressed={view === value}
                  className={`join-item btn btn-xs whitespace-nowrap ${view === value ? "btn-primary" : "btn-ghost border border-base-300"}`}
                  onClick={() => setView(value)}>{label}</button>
              ))}
            </div>
            {view === "image" && solo && (
              <button type="button" className="btn btn-ghost btn-xs" onClick={() => setSoloKey(null)}>
                {tr("psdDiffView.unsolo")}
              </button>
            )}
          </div>
          <div className="min-h-0 flex-1 overflow-auto p-1">
            {loading ? <p className="p-2 text-xs opacity-70">{tr("psdDiffView.comparing")}</p> : failed ? (
              <p className="p-2 text-xs opacity-70">{tr("psdDiffView.couldNotCompareLayers")}</p>
            ) : rows.length === 0 ? (
              <p className="p-2 text-xs opacity-70">{tr("psdDiffView.noLayerChanges")}</p>
            ) : (
              <ul className="space-y-1">
                {rows.map((change) => {
                  const rowKey = changeRowKey(change);
                  const status = visibleChangeKeys.has(rowKey) ? change.kind : "unchanged";
                  const layer = change.after ?? change.before;
                  if (!layer) return null;
                  const thumbnail = change.after ? modified.data?.getLayerThumbnail : original.data?.getLayerThumbnail;
                  const visible = isVisible(change.before, originalVisibility) || isVisible(change.after, modifiedVisibility);
                  return (
                    <li key={rowKey} className={`rounded px-1 py-0.5 ${visible ? "" : "bg-base-300/50 opacity-60"}`}>
                      <div className="flex min-w-0 items-center gap-1.5"
                        style={{ paddingLeft: Math.min(layer.depth, 4) * 8 }}>
                        {view === "image" && <input type="checkbox" className="checkbox checkbox-xs shrink-0"
                          checked={visible} disabled={Boolean(solo)}
                          aria-label={tr("psdLayerPanel.show", layer.name)}
                          onChange={(event) => {
                            const hidden = !event.currentTarget.checked;
                            setOriginalVisibility((current) => setLayerVisibility(current, change.before, hidden));
                            setModifiedVisibility((current) => setLayerVisibility(current, change.after, hidden));
                          }} />}
                        <LayerThumbnail id={layer.id} isGroup={layer.group} hasAdjustment={layer.hasAdjustment} getThumbnail={thumbnail} />
                        {view === "metadata" ? (
                          <button type="button" className={`min-w-0 flex-1 truncate rounded px-1 text-left text-xs ${metadataLayer === change ? "bg-primary/20" : "hover:bg-base-content/10"}`}
                            aria-pressed={metadataLayer === change} title={layer.name}
                            onClick={() => setMetadataKey(rowKey)}>{layer.name}</button>
                        ) : (
                          <span className="min-w-0 flex-1 truncate text-xs" title={layer.name}>{layer.name}</span>
                        )}
                        <span className={`shrink-0 text-xs ${CHANGE_COLOR[status]}`}>{CHANGE_LABEL[status]}</span>
                        {view === "image" && <button type="button" className="btn btn-ghost btn-xs shrink-0"
                          aria-pressed={soloKey === rowKey}
                          aria-label={tr("psdDiffView.solo", layer.name)}
                          onClick={() => setSoloKey((current) => current === rowKey ? null : rowKey)}>
                          {tr("psdDiffView.soloView")}
                        </button>}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
