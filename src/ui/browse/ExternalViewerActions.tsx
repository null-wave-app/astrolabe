import { tr } from "../../lib/i18n";
import { useEffect, useState } from "react";

import { isGitError } from "../../domain/errors";
import {
  getOpenWithAppForFile,
  getOpenWithApps,
  setOpenWithAppForFile,
  subscribeOpenWithApps,
} from "../../lib/openWithApps";
import { joinPath } from "../../lib/path";
import { workspace } from "../../services";
import { OPEN_WITH_DEFAULT_LABEL, registerOpenWithApp } from "../common/openWithActions";

/** 作業ツリーにあるファイルを外部アプリで開く。 */
export function ExternalViewerActions({ repoPath, path, compact = false, variant = "default", onOpenInternal, onOpenComposite, internalDisabled = false }: {
  repoPath: string | null;
  path: string;
  compact?: boolean;
  variant?: "default" | "split";
  onOpenInternal?: () => void;
  onOpenComposite?: () => void;
  internalDisabled?: boolean;
}) {
  const [apps, setApps] = useState(getOpenWithApps);
  const [error, setError] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);
  useEffect(() => subscribeOpenWithApps(() => setApps(getOpenWithApps())), []);
  useEffect(() => {
    if (!menuOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenuOpen(false);
    };
    const onPointerDown = (event: PointerEvent) => {
      const element = event.target as Element | null;
      if (!element?.closest(tr("externalViewerActions.ariaLabelHowToOpenPsd"))) setMenuOpen(false);
    };
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [menuOpen]);
  if (!repoPath) return null;
  const absolutePath = joinPath(repoPath, path);
  const preferredApp = getOpenWithAppForFile(path);

  const run = async (action: () => Promise<void>) => {
    setError("");
    try {
      await action();
    } catch (cause) {
      if (isGitError(cause) && cause.kind === "canceled") return;
      const detail = isGitError(cause) ? cause.raw || cause.message : cause instanceof Error ? cause.message : String(cause);
      setError(tr("externalViewerActions.couldNotOpenInExternalApp", detail));
    }
  };

  const openWith = (app: string | null) => void run(() => workspace.openPathWith(absolutePath, app));
  const addViewer = () => void run(async () => {
    const executable = await registerOpenWithApp();
    if (!executable) return;
    setOpenWithAppForFile(path, executable);
    await workspace.openPathWith(absolutePath, executable);
  });
  if (variant === "split") {
    return (
      <div className="flex min-w-0 flex-col items-end gap-1">
        <div className="relative flex join" aria-label={tr("externalViewerActions.howToOpenAPsd")}>
          <button type="button" className={`btn btn-primary join-item ${compact ? "btn-xs" : "btn-sm"}`}
            aria-label={tr("externalViewerActions.openInBuiltInViewer")} disabled={internalDisabled} onClick={onOpenInternal}>
            {tr("externalViewerActions.openInBuiltInViewer")}
          </button>
          <button type="button" className={`btn btn-primary join-item px-2 ${compact ? "btn-xs" : "btn-sm"}`}
            aria-haspopup="menu" aria-expanded={menuOpen} aria-label={tr("externalViewerActions.chooseHowToOpen")}
            onClick={() => setMenuOpen((open) => !open)}>
            ▼
          </button>
          {menuOpen && (
            <div role="menu" className="absolute right-0 top-full z-20 mt-1 max-h-64 min-w-52 overflow-y-auto rounded-md border border-base-300 bg-base-100 p-1 shadow-lg">
              <button type="button" role="menuitem" className="btn btn-ghost btn-xs w-full justify-start"
                onClick={() => { setMenuOpen(false); openWith(null); }}>
                {OPEN_WITH_DEFAULT_LABEL}
              </button>
              {apps.map((app) => (
                <button key={app.path} type="button" role="menuitem" className="btn btn-ghost btn-xs w-full justify-start"
                  onClick={() => { setMenuOpen(false); openWith(app.path); }}>
                  {tr("externalViewerActions.openWith2", app.name)}
                </button>
              ))}
              <button type="button" role="menuitem" className="btn btn-ghost btn-xs w-full justify-start"
                onClick={() => { setMenuOpen(false); addViewer(); }}>
                {tr("externalViewerActions.chooseExternalApp")}
              </button>
              {onOpenComposite && (
                <button type="button" role="menuitem" className="btn btn-ghost btn-xs w-full justify-start"
                  onClick={() => { setMenuOpen(false); onOpenComposite(); }}>
                  {tr("browsePsdView.compositeOnly")}
                </button>
              )}
            </div>
          )}
        </div>
        {error && <p role="alert" className="max-w-md break-words text-right text-xs text-error">{error}</p>}
      </div>
    );
  }
  return (
    <div className="flex min-w-0 flex-col items-end gap-1">
      <div className="flex flex-wrap justify-end gap-1" aria-label={tr("externalViewerActions.openWorkingTreeFileInExternal")}>
        <button type="button" className={`btn btn-outline max-w-full ${compact ? "btn-xs" : "btn-sm"}`}
          onClick={() => openWith(preferredApp?.path ?? null)}>
          <span className="truncate">{preferredApp ? tr("externalViewerActions.openWith2", preferredApp.name) : OPEN_WITH_DEFAULT_LABEL}</span>
        </button>
        <select className={`select select-bordered max-w-full ${compact ? "select-xs" : "select-sm"}`}
          aria-label={tr("externalViewerActions.selectExternalApp")} value=""
          onChange={(event) => {
            const selection = event.currentTarget.value;
            if (selection === "add") addViewer();
            else if (selection === "default") openWith(null);
            else if (selection) openWith(selection);
          }}>
          <option value="" disabled>{tr("externalViewerActions.chooseExternalApp2")}</option>
          {preferredApp && <option value="default">{OPEN_WITH_DEFAULT_LABEL}</option>}
          {apps.map((app) => <option key={app.path} value={app.path}>{app.name}</option>)}
          <option value="add">{tr("externalViewerActions.specifyRegisterAnApp")}</option>
        </select>
      </div>
      {error && <p role="alert" className="max-w-md break-words text-right text-xs text-error">{error}</p>}
    </div>
  );
}
