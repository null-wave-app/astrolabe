import { tr } from "../../lib/i18n";
import { reloadViewers, useViewerRegistry } from "./viewerRegistry";

export function ViewerSettings() {
  const { plugins, directory, error } = useViewerRegistry();
  return <div className="space-y-3 py-2 text-sm">
    <h3 className="font-semibold">{tr("settingsModal.viewerPlugin")}</h3>
    <p>{tr("viewerSettings.placeThePluginFolderBelowAnd")}</p>
    <div className="flex items-center gap-2">
      <input className="input input-sm min-w-0 flex-1 font-mono" readOnly aria-label={tr("viewerSettings.pluginStorageLocation")}
        value={directory} onFocus={e => e.target.select()} />
      <button className="btn btn-sm" onClick={() => void reloadViewers()}>{tr("commandLogModal.reload")}</button>
    </div>
    <p className="text-xs opacity-80">{tr("viewerSettings.theSelectedPluginCanReadThe")}</p>
    {error && <p role="alert">{error}</p>}
    <div className="rounded border border-base-300 p-2">{tr("viewerSettings.psdLayerViewer")}　<span className="badge badge-sm">{tr("viewerSettings.builtIn")}</span></div>
    {plugins.map(p => <div className="rounded border border-base-300 p-2" key={p.id}>
      <strong>{p.name}</strong> <span className="text-xs opacity-70">{p.id}</span>
      <div className="text-xs">{p.extensions.map(x => "." + x).join(" / ")}　{p.supports.map(x => x === "preview" ? tr("viewerSettings.view") : tr("branchDiffModal.diff")).join("・")}</div>
    </div>)}
    {!error && plugins.length === 0 && <p className="text-xs opacity-70">{tr("viewerSettings.noExternalViewersAvailable")}</p>}
  </div>;
}
