import { tr } from "../../lib/i18n";
import { useEffect, useMemo, useRef, useState } from "react";

import { type PsdLayerInfo } from "./psdViewer";

export interface PsdLayerPanelProps {
  title: string;
  layers: PsdLayerInfo[];
  visibility: ReadonlyMap<string, boolean>;
  onToggleVisibility: (id: string, hidden: boolean, originalHidden: boolean) => void;
  getThumbnail?: (id: string) => string | null;
  emptyLabel?: string;
}

function collectGroupIds(layers: PsdLayerInfo[], output = new Set<string>()): Set<string> {
  for (const layer of layers) {
    if (layer.children.length > 0) {
      output.add(layer.id);
      collectGroupIds(layer.children, output);
    }
  }
  return output;
}

/**
 * Generate layer previews only after a row is near the viewport.  A PSD can
 * contain thousands of layers, so rendering every thumbnail at mount time
 * would allocate a corresponding number of canvases/data URLs.
 */
export function LayerThumbnail({
  id,
  isGroup,
  hasAdjustment,
  getThumbnail,
}: {
  id: string;
  isGroup: boolean;
  hasAdjustment: boolean;
  getThumbnail?: (id: string) => string | null;
}) {
  const hostRef = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);
  const [requested, setRequested] = useState(false);
  const [src, setSrc] = useState<string | null>(null);

  useEffect(() => {
    // The same layer id can be reused after switching revisions. Do not keep
    // a data URL generated for the previous document.
    setVisible(false);
    setRequested(false);
    setSrc(null);
  }, [getThumbnail, id]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host || !getThumbnail || isGroup || hasAdjustment) return;
    if (typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) {
        setVisible(true);
        observer.disconnect();
      }
    }, { rootMargin: "120px" });
    observer.observe(host);
    return () => observer.disconnect();
  }, [getThumbnail, hasAdjustment, isGroup]);

  useEffect(() => {
    if (!visible || requested || !getThumbnail) return;
    setRequested(true);
    setSrc(getThumbnail(id));
  }, [getThumbnail, id, requested, visible]);

  const fallback = isGroup ? "▣" : hasAdjustment ? "◐" : "◇";
  return (
    <span
      ref={hostRef}
      className="flex h-6 w-8 shrink-0 items-center justify-center overflow-hidden rounded border border-base-300 bg-base-100 text-[13px] opacity-80"
      aria-hidden="true"
      title={src ? tr("psdLayerPanel.layerThumbnail") : isGroup ? tr("psdLayerPanel.group") : hasAdjustment ? tr("psdLayerPanel.adjustmentLayer") : tr("psdLayerPanel.imageLayer")}
    >
      {src ? <img src={src} alt="" className="h-full w-full object-contain" draggable={false} /> : fallback}
    </span>
  );
}

function LayerRows({
  layers,
  depth,
  visibility,
  inheritedHidden,
  collapsed,
  onToggleVisibility,
  onToggleCollapse,
  getThumbnail,
}: {
  layers: PsdLayerInfo[];
  depth: number;
  visibility: ReadonlyMap<string, boolean>;
  inheritedHidden: boolean;
  collapsed: ReadonlySet<string>;
  onToggleVisibility: PsdLayerPanelProps["onToggleVisibility"];
  onToggleCollapse: (id: string) => void;
  getThumbnail?: (id: string) => string | null;
}) {
  return (
    <ul
      className={`flex flex-col gap-0.5 ${depth > 0 ? "ml-2 border-l border-base-300/60 pl-2" : "pl-1"}`}
      aria-label={tr("psdLayerPanel.psdLayerList")}
    >
      {layers.map((layer) => {
        const overriddenHidden = visibility.has(layer.id) ? visibility.get(layer.id) === true : layer.hidden;
        const rowHidden = inheritedHidden || overriddenHidden;
        const isGroup = layer.children.length > 0;
        return (
          <li key={layer.id}>
            <div className={`flex min-w-0 flex-wrap items-center gap-1 rounded px-1 py-0.5 text-[11px] ${rowHidden ? "bg-base-300/50 opacity-50" : isGroup ? "bg-base-content/5 font-medium" : "hover:bg-base-content/10"}`}>
              {isGroup ? (
                <button
                  type="button"
                  className="btn btn-square btn-ghost btn-xs h-5 min-h-0 w-5 shrink-0 p-0"
                  aria-label={collapsed.has(layer.id) ? tr("psdLayerPanel.expand", layer.name) : tr("psdLayerPanel.collapse", layer.name)}
                  onClick={() => onToggleCollapse(layer.id)}
                >
                  {collapsed.has(layer.id) ? "▸" : "▾"}
                </button>
              ) : <span className="w-5 shrink-0" />}
              <LayerThumbnail
                id={layer.id}
                isGroup={isGroup}
                hasAdjustment={layer.hasAdjustment}
                getThumbnail={getThumbnail}
              />
              <input
                type="checkbox"
                className="checkbox checkbox-xs shrink-0"
                aria-label={tr("psdLayerPanel.show", layer.name)}
                checked={!rowHidden}
                disabled={inheritedHidden}
                onChange={(event) => onToggleVisibility(layer.id, !event.currentTarget.checked, layer.hidden)}
              />
              <span className="min-w-[5rem] flex-1 truncate" title={layer.name}>{layer.name}</span>
              {isGroup && <span className="badge badge-xs badge-ghost">{tr("psdLayerPanel.group")}</span>}
              {layer.hasMask && <span className="badge badge-xs badge-info" title={tr("psdLayerPanel.hasLayerMask")}>{tr("psdLayerPanel.mask")}</span>}
              {layer.hasRealMask && <span className="badge badge-xs badge-info" title={tr("psdLayerPanel.hasLayerMask2")}>{tr("psdLayerPanel.mask2")}</span>}
              {layer.hasAdjustment && <span className="badge badge-xs badge-warning" title={tr("psdLayerPanel.adjustmentLayer")}>{tr("psdLayerPanel.adjustment")}{layer.adjustmentType ? `:${layer.adjustmentType}` : ""}</span>}
              {layer.hasVectorMask && <span className="badge badge-xs badge-secondary" title={tr("psdLayerPanel.hasVectorMask")}>{tr("psdLayerPanel.vector")}</span>}
              <span className="shrink-0 font-mono text-[10px] opacity-60">{layer.blendMode}</span>
              {layer.opacity < 1 && <span className="shrink-0 text-[10px] opacity-60">{Math.round(layer.opacity * 100)}%</span>}
            </div>
            {isGroup && !collapsed.has(layer.id) && (
              <LayerRows
                layers={layer.children}
                depth={depth + 1}
                visibility={visibility}
                inheritedHidden={rowHidden}
                collapsed={collapsed}
                onToggleVisibility={onToggleVisibility}
                onToggleCollapse={onToggleCollapse}
                getThumbnail={getThumbnail}
              />
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function PsdLayerPanel({
  title,
  layers,
  visibility,
  onToggleVisibility,
  getThumbnail,
  emptyLabel = tr("psdLayerPanel.noLayerInformation"),
}: PsdLayerPanelProps) {
  const groupIds = useMemo(() => collectGroupIds(layers), [layers]);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  useEffect(() => setCollapsed(new Set()), [layers]);
  const toggleCollapse = (id: string) => {
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  return (
    <section className="flex min-h-0 flex-1 flex-col border-base-300">
      <div className="flex shrink-0 items-center gap-1 border-b border-base-300 px-2 py-1 text-xs font-semibold">
        <span className="min-w-0 flex-1 truncate">{title}</span>
        {groupIds.size > 0 && (
          <>
            <button type="button" className="btn btn-ghost btn-xs h-5 min-h-0 px-1" onClick={() => setCollapsed(new Set(groupIds))}>
              {tr("psdLayerPanel.collapseAll")}
            </button>
            <button type="button" className="btn btn-ghost btn-xs h-5 min-h-0 px-1" onClick={() => setCollapsed(new Set())}>
              {tr("psdLayerPanel.expandAll")}
            </button>
          </>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-auto p-1">
        {layers.length > 0 ? (
          <LayerRows
            layers={layers}
            depth={0}
            visibility={visibility}
            inheritedHidden={false}
            collapsed={collapsed}
            onToggleVisibility={onToggleVisibility}
            onToggleCollapse={toggleCollapse}
            getThumbnail={getThumbnail}
          />
        ) : <p className="p-2 text-xs opacity-60">{emptyLabel}</p>}
      </div>
    </section>
  );
}

/** Build a visibility override map that isolates one layer (and keeps its ancestors visible). */
export function isolatePsdLayer(
  layers: PsdLayerInfo[],
  selectedId: string | null,
  base: ReadonlyMap<string, boolean> = new Map(),
): Map<string, boolean> {
  if (!selectedId) return new Map(base);
  const output = new Map<string, boolean>();
  const copyBase = (nodes: PsdLayerInfo[]) => {
    for (const layer of nodes) {
      if (base.has(layer.id)) output.set(layer.id, base.get(layer.id) === true);
      copyBase(layer.children);
    }
  };
  const visit = (nodes: PsdLayerInfo[]): boolean => {
    let found = false;
    for (const layer of nodes) {
      if (layer.id === selectedId) {
        output.set(layer.id, false);
        copyBase(layer.children);
        found = true;
      } else if (layer.children.length > 0) {
        const childFound = visit(layer.children);
        output.set(layer.id, !childFound);
        found = found || childFound;
      } else {
        output.set(layer.id, true);
      }
    }
    return found;
  };
  visit(layers);
  return output;
}
