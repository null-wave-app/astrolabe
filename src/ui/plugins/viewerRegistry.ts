import { tr } from "../../lib/i18n";
import { useEffect, useSyncExternalStore } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import type { ViewerManifest, ViewerContext } from "../../../viewer-sdk";

type Snapshot = { plugins: ViewerManifest[]; directory: string; error?: string; revision: number };
let state: Snapshot = { plugins: [], directory: "", revision: 0 };
const listeners = new Set<() => void>();
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
let requested = false;
let requestId = 0;
export async function reloadViewers() {
  requested = true;
  const request = ++requestId;
  try {
    const [plugins, directory] = await Promise.all([
      invoke<ViewerManifest[]>("list_viewer_plugins"),
      invoke<string>("viewer_plugin_directory"),
    ]);
    if (request !== requestId) return;
    state = { plugins, directory, revision: request };
  } catch {
    if (request !== requestId) return;
    state = { plugins: [], directory: "", error: tr("viewerRegistry.couldNotLoadPluginList"), revision: request };
  }
  listeners.forEach(fn => fn());
}
export function useViewerRegistry() {
  const current = useSyncExternalStore(subscribe, () => state);
  useEffect(() => {
    if (!requested && isTauri()) void reloadViewers();
  }, []);
  return current;
}
export function matches(plugin: ViewerManifest, mode: ViewerContext["mode"], path: string) {
  const extension = /\.([^./\\]+)$/.exec(path)?.[1].toLowerCase();
  return plugin.apiVersion === 1 && plugin.entry === "index.html" && plugin.supports.includes(mode)
    && !!extension && plugin.extensions.some(ext => ext.toLowerCase() === extension);
}
