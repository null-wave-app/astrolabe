import { tr } from "../../lib/i18n";
import { useState } from "react";

import { useAppStore } from "../../store/app";
import { CommandHistoryTab } from "./CommandHistoryTab";
import { TerminalSurface } from "./TerminalSurface";

type PanelTab = "terminal" | "log";

/** Persistent integrated PTYs plus the existing application execution log. The panel itself
 * always stays mounted; the resizable parent collapses it when hidden so live sessions survive. */
export function CommandLogPanel() {
  const open = useAppStore((s) => s.terminalOpen);
  const setOpen = useAppStore((s) => s.setTerminalOpen);
  const shell = useAppStore((s) => s.terminalShell);
  const repoPath = useAppStore((s) => s.repoPath);
  const repoTabs = useAppStore((s) => s.repoTabs);
  const [tab, setTab] = useState<PanelTab>("terminal");
  const sessionRepos = repoPath && !repoTabs.includes(repoPath) ? [...repoTabs, repoPath] : repoTabs;
  const currentRepoIsKnown = !!repoPath && sessionRepos.includes(repoPath);

  return (
    <div className="flex min-h-0 flex-1 flex-col border-t border-base-300 bg-base-200">
      <div className="flex h-8 shrink-0 items-center gap-2 border-b border-base-300 px-2 text-xs">
        <div className="join" role="tablist" aria-label={tr("commandLogPanel.terminalPanel")}>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "terminal"}
            className={`btn btn-xs join-item ${tab === "terminal" ? "btn-active" : "btn-ghost"}`}
            onClick={() => setTab("terminal")}
          >
            {tr("titleBar.terminal")}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "log"}
            className={`btn btn-xs join-item ${tab === "log" ? "btn-active" : "btn-ghost"}`}
            onClick={() => setTab("log")}
          >
            {tr("commandLogPanel.executionLog")}
          </button>
        </div>
        <span className="min-w-0 flex-1" />
        {tab === "terminal" && (
          <span
            className="badge badge-ghost badge-sm font-mono opacity-70"
            title={tr("commandLogPanel.newShellsStartWithChangeIn", shell)}
          >
            shell: {shell}
          </span>
        )}
        <button
          type="button"
          className="btn btn-circle btn-xs btn-ghost"
          aria-label={tr("commandLogPanel.hideTerminalPanel")}
          title={tr("commandLogPanel.hidePanelSessionContinues")}
          onClick={() => setOpen(false)}
        >
          ✕
        </button>
      </div>

      <div className={`flex min-h-0 flex-1 flex-col ${tab === "terminal" ? "" : "hidden"}`}>
        {!repoPath && sessionRepos.length === 0 && (
          <div className="flex flex-1 items-center justify-center p-4 text-xs opacity-60">
            {tr("commandLogPanel.openARepositoryToStartA")}
          </div>
        )}
        {repoPath && !currentRepoIsKnown && (
          <div className="flex flex-1 items-center justify-center p-4 text-xs opacity-60">
            {tr("commandLogPanel.preparingRepository")}
          </div>
        )}
        {sessionRepos.map((path) => (
          <TerminalSurface
            key={path}
            workspace={{ kind: "repo", path }}
            shell={shell}
            active={path === repoPath}
            visible={open && tab === "terminal"}
          />
        ))}
      </div>

      <div className={`flex min-h-0 flex-1 flex-col ${tab === "log" ? "" : "hidden"}`}>
        <CommandHistoryTab active={open && tab === "log"} />
      </div>
    </div>
  );
}
