import { tr } from "../../lib/i18n";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getTerminalShellOptions } from "../../lib/terminalShell";

import { CommandHistoryTab } from "./CommandHistoryTab";
import { TerminalSurface } from "./TerminalSurface";
import { terminalWorkspaceKey, type TerminalWorkspace } from "./terminalWorkspace";

interface TerminalTab {
  id: number;
  label: string;
  shell: string;
}

/** Return distinct mounted workspaces, keeping the active one first. */
export function terminalSessionWorkspaces(
  workspace: TerminalWorkspace | null,
  workspaces: TerminalWorkspace[] = [],
): TerminalWorkspace[] {
  const result: TerminalWorkspace[] = [];
  const seen = new Set<string>();
  for (const candidate of workspace ? [workspace, ...workspaces] : workspaces) {
    const key = terminalWorkspaceKey(candidate);
    if (!candidate.path || seen.has(key)) continue;
    seen.add(key);
    result.push(candidate);
  }
  return result;
}

function defaultTerminalTab(shell: string): TerminalTab {
  return { id: 1, label: tr("explorerTerminalPanel.terminal1"), shell };
}

export interface ExplorerTerminalPanelProps {
  /** Explicit terminal context. The path is the PTY cwd; kind controls session identity/UI. */
  workspace: TerminalWorkspace | null;
  /** Other workspaces whose mounted sessions should survive switching. */
  workspaces?: TerminalWorkspace[];
  /** Workspace transition in progress; suppresses PTY visibility until it is ready. */
  workspaceTransition?: TerminalWorkspace | null;
  shell: string;
  open: boolean;
  onClose?: () => void;
  className?: string;
}

/** Lower terminal dock for the Explorer workspace. */
export function ExplorerTerminalPanel({
  workspace,
  workspaces = [],
  workspaceTransition = null,
  shell,
  open,
  onClose,
  className = "",
}: ExplorerTerminalPanelProps) {
  const sessionWorkspaces = useMemo(
    () => terminalSessionWorkspaces(workspace, workspaces),
    [workspace, workspaces],
  );
  const currentKey = workspace ? terminalWorkspaceKey(workspace) : null;
  const transitioning = !!workspaceTransition;
  const canShowLog = workspace?.kind === "repo";
  const shellOptions = useMemo(() => getTerminalShellOptions(), []);
  const nextIdRef = useRef(2);
  const [tabsByWorkspace, setTabsByWorkspace] = useState<Record<string, TerminalTab[]>>(() =>
    currentKey && open && !transitioning ? { [currentKey]: [defaultTerminalTab(shell)] } : {},
  );
  const [activeByWorkspace, setActiveByWorkspace] = useState<Record<string, number>>(() =>
    currentKey && open && !transitioning ? { [currentKey]: 1 } : {},
  );
  const [showLog, setShowLog] = useState(false);
  const showingLog = canShowLog && showLog;

  useEffect(() => {
    if (!currentKey || !open || showingLog || transitioning) return;
    setTabsByWorkspace((current) =>
      current[currentKey] ? current : { ...current, [currentKey]: [defaultTerminalTab(shell)] },
    );
    setActiveByWorkspace((current) => (current[currentKey] != null ? current : { ...current, [currentKey]: 1 }));
  }, [currentKey, open, shell, showingLog, transitioning]);
  useEffect(() => {
    if (!open || !canShowLog) setShowLog(false);
  }, [canShowLog, open]);

  const tabs = currentKey ? (tabsByWorkspace[currentKey] ?? [defaultTerminalTab(shell)]) : [];
  const activeId = currentKey ? (activeByWorkspace[currentKey] ?? tabs[0]?.id) : undefined;
  const activeTab = tabs.find((tab) => tab.id === activeId) ?? tabs[0];
  const addTab = useCallback(
    (nextShell: string) => {
      if (!currentKey) return;
      const id = nextIdRef.current;
      nextIdRef.current += 1;
      setTabsByWorkspace((current) => {
        const currentTabs = current[currentKey] ?? [defaultTerminalTab(shell)];
        return { ...current, [currentKey]: [...currentTabs, { id, label: tr("explorerTerminalPanel.terminal", id), shell: nextShell }] };
      });
      setActiveByWorkspace((current) => ({ ...current, [currentKey]: id }));
      setShowLog(false);
    },
    [currentKey, shell],
  );
  const closeTab = useCallback(
    (id: number) => {
      if (!currentKey) return;
      const currentTabs = tabsByWorkspace[currentKey] ?? [defaultTerminalTab(shell)];
      if (currentTabs.length <= 1) return;
      const index = currentTabs.findIndex((tab) => tab.id === id);
      if (index < 0) return;
      const next = currentTabs.filter((tab) => tab.id !== id);
      setTabsByWorkspace((current) => ({ ...current, [currentKey]: next }));
      if (activeId === id)
        setActiveByWorkspace((current) => ({
          ...current,
          [currentKey]: next[Math.max(0, index - 1)]?.id ?? next[0].id,
        }));
    },
    [activeId, currentKey, shell, tabsByWorkspace],
  );
  const closePanel = useCallback(() => {
    setShowLog(false);
    onClose?.();
  }, [onClose]);
  const selectTab = (id: number) => {
    if (!currentKey) return;
    setActiveByWorkspace((current) => ({ ...current, [currentKey]: id }));
    setShowLog(false);
  };

  return (
    <div className={`flex min-h-0 min-w-0 flex-1 flex-col border-t border-base-300 bg-base-200 ${className}`}>
      <div className="flex min-h-8 shrink-0 items-center gap-1 overflow-x-auto border-b border-base-300 px-2 py-1 text-xs">
        <div className="flex min-w-0 flex-1 items-center gap-1" role="tablist" aria-label={tr("explorerTerminalPanel.terminalTabs")}>
          {tabs.map((tab) => (
            <div key={tab.id} className="join shrink-0">
              <button
                type="button"
                role="tab"
                aria-selected={!showingLog && activeId === tab.id}
                className={`btn btn-xs join-item max-w-44 truncate ${!showingLog && activeId === tab.id ? "btn-active" : "btn-ghost"}`}
                title={tab.label}
                onClick={() => selectTab(tab.id)}
              >
                {tab.label}
              </button>
              <button
                type="button"
                className={`btn btn-xs join-item px-1 ${!showingLog && activeId === tab.id ? "btn-active" : "btn-ghost"}`}
                aria-label={tr("explorerTerminalPanel.close", tab.label)}
                title={tr("explorerTerminalPanel.close", tab.label)}
                disabled={tabs.length <= 1}
                onClick={() => closeTab(tab.id)}
              >
                ×
              </button>
            </div>
          ))}
          <label className="btn btn-xs btn-ghost relative shrink-0 focus-within:outline" title={tr("explorerTerminalPanel.newTerminal")}>
            <span aria-hidden="true">+</span>
            <select
              className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
              aria-label={tr("explorerTerminalPanel.newTerminalShell")}
              value=""
              disabled={!workspace || transitioning}
              onChange={(event) => addTab(event.currentTarget.value)}
            >
              <option value="" disabled hidden>
                {tr("explorerTerminalPanel.selectShell")}
              </option>
              {shellOptions.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          {canShowLog && (
            <button
              type="button"
              role="tab"
              aria-selected={showingLog}
              className={`btn btn-xs shrink-0 ${showingLog ? "btn-active" : "btn-ghost"}`}
              onClick={() => setShowLog(true)}
            >
              {tr("commandLogPanel.executionLog")}
            </button>
          )}
        </div>
        {onClose && (
          <button
            type="button"
            className="btn btn-circle btn-xs btn-ghost shrink-0"
            aria-label={tr("commandLogPanel.hideTerminalPanel")}
            title={tr("explorerTerminalPanel.hideTerminalPanelSessionContinues")}
            onClick={closePanel}
          >
            ×
          </button>
        )}
      </div>
      <div className={`flex min-h-0 flex-1 flex-col ${showingLog ? "hidden" : ""}`}>
        {sessionWorkspaces.length === 0 ? (
          <div className="flex flex-1 items-center justify-center p-4 text-xs opacity-60">
            {tr("explorerTerminalPanel.openAFolderOrRepositoryTo")}
          </div>
        ) : (
          sessionWorkspaces.flatMap((entry) => {
            const entryKey = terminalWorkspaceKey(entry);
            const isCurrentWorkspace = entryKey === currentKey;
            const canCreateVisibleSession = isCurrentWorkspace && open && !showingLog && !transitioning;
            const pathTabs =
              tabsByWorkspace[entryKey] ?? (canCreateVisibleSession ? [defaultTerminalTab(shell)] : []);
            return pathTabs.map((tab) => (
              <TerminalSurface
                key={`${entryKey}:${tab.id}`}
                workspace={entry}
                shell={tab.shell}
                active={isCurrentWorkspace && !showingLog && tab.id === activeTab?.id}
                visible={open && !showingLog && !transitioning && isCurrentWorkspace}
              />
            ));
          })
        )}
      </div>
      {canShowLog && (
        <div className={`flex min-h-0 flex-1 flex-col ${showingLog ? "" : "hidden"}`}>
          <CommandHistoryTab active={open && showingLog} />
        </div>
      )}
    </div>
  );
}
