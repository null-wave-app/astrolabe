import { tr } from "../../lib/i18n";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useAppStore } from "../../store/app";
import { useWorkspaceRoot } from "../../lib/workspaceKind";
import { gitBrowseFileSource, type BrowseFileSource } from "../browse/browseFileSource";
import type { DiffTarget } from "../diff/diffTarget";
import { matches, useViewerRegistry } from "./viewerRegistry";
import { frameDocument, MAX_BYTES, metadata, serveViewer, type Handshake, type Selection } from "./session";

function ViewerFrame({ id, selection, root, source, context }: {
  id: string; selection: Selection; root: string; source: BrowseFileSource; context: Handshake;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    let dispose: (() => void) | undefined;
    let cancelled = false;
    const token = crypto.randomUUID();
    function connect(event: MessageEvent) {
      if (cancelled || dispose || !frame.current || event.source !== frame.current.contentWindow ||
        event.origin !== "null" || event.data?.type !== "astrolabe-connect" ||
        event.data.token !== token || event.ports.length !== 1) return;
      clearTimeout(timeout);
      dispose = serveViewer(event.ports[0], context, async side => {
        const file = selection[side]!;
        const local = source.cacheKey !== null;
        const bytes = await invoke<ArrayBuffer>("plugin_file_bytes", {
          root: local ? root : null, expectedRepo: local ? null : root,
          path: file.path, ref: file.ref, maxBytes: context[side]!.size,
        });
        return bytes;
      });
    }
    window.addEventListener("message", connect);
    const timeout = setTimeout(() => setError(true), 12000);
    void invoke<string>("load_viewer_plugin", { id }).then(html => {
      if (!cancelled && frame.current) frame.current.srcdoc = frameDocument(html, token);
    }).catch(() => { if (!cancelled) setError(true); });
    return () => {
      cancelled = true;
      clearTimeout(timeout);
      window.removeEventListener("message", connect);
      dispose?.();
    };
  }, [id, root, source, context, selection]);
  if (error) return <p className="p-3 text-sm" role="alert">{tr("viewerSlot.couldNotStartThePluginYou")}</p>;
  return <iframe ref={frame} className="min-h-0 w-full flex-1 border-0" title={id}
    sandbox="allow-scripts" referrerPolicy="no-referrer" />;
}

interface GuestProps { id: string; root: string; source: BrowseFileSource; selection: Selection }

function Guest(props: GuestProps) {
  const { root, source, selection } = props;
  const limit = useAppStore(s => s.largeFileSoftWarningThresholdMiB);
  const layout = useAppStore(s => s.diffViewMode);
  const contentMode = useAppStore(s => s.diffContentMode);
  const [context, setContext] = useState<Handshake>();
  const [approved, setApproved] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let cancelled = false;
    async function describe(file: Selection["original"]) {
      if (!file) return null;
      const size = await source.fileSize(file.path, file.ref);
      return metadata(file, size, source.cacheKey !== null);
    }
    void Promise.all([describe(selection.original), describe(selection.modified)]).then(([original, modified]) => {
      if (!cancelled) setContext({ original, modified, mode: selection.mode, layout, contentMode,
        theme: document.documentElement.dataset.theme ?? "" });
    }).catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, [root, source, selection, layout, contentMode]);
  if (failed) return <p className="p-3 text-sm" role="alert">{tr("viewerSlot.couldNotCheckFileSize")}</p>;
  if (!context) return <p className="p-3 text-sm">{tr("browseTextViewer.checkingSize")}</p>;
  const files = [context.original, context.modified];
  if (files.some(file => file && file.size > MAX_BYTES)) return <p className="p-3 text-sm">{tr("viewerSlot.pluginsCannotOpenFilesOver128")}</p>;
  if (!approved && files.some(file => file && file.size >= (/\.psd$/i.test(file.path) ? Math.min(limit, 25) : limit) * 1024 ** 2)) {
    return <div className="m-auto flex flex-col gap-2 text-sm">
      <p>{tr("viewerSlot.openTheLargeFileWithA")}</p>
      {files.map((file, i) => file && <p key={i}>{file.name}　{(file.size / 1024 ** 2).toFixed(1)} MiB</p>)}
      <button className="btn btn-sm btn-primary" onClick={() => setApproved(true)}>{tr("viewerSlot.load")}</button>
    </div>;
  }
  return <ViewerFrame {...props} context={context} />;
}

function ViewerSlot({ children, autoHeight, path, selection, source = gitBrowseFileSource }: {
  autoHeight?: boolean; children: ReactNode; path: string; selection: Selection; source?: BrowseFileSource;
}) {
  const { plugins, revision } = useViewerRegistry();
  const root = useWorkspaceRoot();
  const options = plugins.filter(p => matches(p, selection.mode, path));
  const [chosen, setChosen] = useState<GuestProps & { key: string }>();
  const key = JSON.stringify([root, source.cacheKey, selection, revision]);
  const active = chosen?.key === key && options.some(p => p.id === chosen.id) ? chosen : null;
  if (!root || !options.length) return <>{children}</>;
  return <>
    <div className="flex shrink-0 items-center justify-end gap-2 border-b border-base-300 px-2 py-1 text-xs">
      <label>{tr("viewerSlot.viewer")} <select className="select select-xs w-auto max-w-64" value={active?.id ?? ""}
        onChange={e => setChosen(e.target.value ? { key, id: e.target.value, selection, source, root } : undefined)}>
        <option value="">{tr("viewerSlot.builtInViewer")}</option>
        {options.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select></label>
    </div>
    {active ? <div className={autoHeight ? "flex h-[70vh] flex-col" : "flex min-h-0 flex-1 flex-col"}><Guest key={active.id + key} id={active.id} source={active.source} root={active.root} selection={active.selection} /></div> : children}
  </>;
}

export function PreviewSlot({ path, source, children }: { path: string; source: BrowseFileSource; children: ReactNode }) {
  return <ViewerSlot path={path} source={source} selection={{
    mode: "preview", original: null, modified: { path, ref: { kind: "workdir" } },
  }}>{children}</ViewerSlot>;
}

export function DiffSlot({ target, children, autoHeight }: { autoHeight?: boolean; target: DiffTarget; children: ReactNode }) {
  return <ViewerSlot autoHeight={autoHeight} path={target.path} selection={{
    mode: "diff",
    original: target.originalRef && { path: target.originalPath, ref: target.originalRef },
    modified: target.modifiedRef && { path: target.modifiedPath, ref: target.modifiedRef },
  }}>{children}</ViewerSlot>;
}
