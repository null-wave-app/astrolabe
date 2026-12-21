import { tr } from "../../lib/i18n";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Group, Panel, Separator, useDefaultLayout, usePanelRef } from "react-resizable-panels";
import type { TerminalPresentation } from "../../lib/terminalPresentation";

import { LAYOUT_ID_DOCK } from "../common/layout";
import { ExplorerTerminalPanel } from "./ExplorerTerminalPanel";
import type { TerminalWorkspace } from "./terminalWorkspace";

const storage = typeof localStorage !== "undefined" ? localStorage : undefined;
const HEIGHT_KEY = "gitgui.terminalDrawerHeight";
const DEFAULT_HEIGHT = 280;

function storedHeight(): number {
  const value = Number(storage?.getItem(HEIGHT_KEY));
  return Number.isFinite(value) && value >= 120 ? value : DEFAULT_HEIGHT;
}

/** A workspace-wide, persistent terminal drawer. It deliberately lives outside BrowseView so
 * opening a shell never changes the user's current Explorer/History/Staging page. */
export function TerminalDrawer({
  children,
  workspace,
  workspaces,
  workspaceTransition,
  shell,
  open,
  presentation,
  pageHost,
  expanded,
  onCollapse,
  onClose,
}: {
  children: ReactNode;
  workspace: TerminalWorkspace | null;
  workspaces?: TerminalWorkspace[];
  workspaceTransition?: TerminalWorkspace | null;
  shell: string;
  open: boolean;
  presentation: TerminalPresentation;
  pageHost: HTMLDivElement | null;
  expanded: boolean;
  onCollapse: () => void;
  onClose: () => void;
}) {
  const panelRef = usePanelRef();
  const drawerHost = useRef<HTMLDivElement>(null);
  const [surfaceHost] = useState(() => {
    const host = document.createElement("div");
    host.dataset.terminalPanel = "";
    host.dataset.workspaceScope = "terminal";
    host.setAttribute("role", "region");
    host.setAttribute("aria-label", tr("titleBar.terminal"));
    host.tabIndex = -1;
    host.className = "flex min-h-0 flex-1 flex-col";
    return host;
  });
  // Moving only the portal host preserves both terminal tabs and PTY sessions.
  useLayoutEffect(() => {
    const destination = expanded
      ? document.body
      : presentation === "page" && pageHost
        ? pageHost
        : drawerHost.current;
    if (!destination) return;
    const focused = document.activeElement;
    const restoreFocus = focused instanceof HTMLElement && surfaceHost.contains(focused);
    surfaceHost.className = expanded
      ? "fixed inset-x-[2.5vw] top-10 bottom-2 z-[1001] flex min-h-0 flex-col rounded border border-base-300 bg-base-200 shadow-[0_0_0_100vmax_rgba(0,0,0,0.55)]"
      : "flex min-h-0 flex-1 flex-col";
    destination.appendChild(surfaceHost);
    if (restoreFocus) focused.focus({ preventScroll: true });
  }, [expanded, pageHost, presentation, surfaceHost]);
  useLayoutEffect(() => () => surfaceHost.remove(), [surfaceHost]);
  useLayoutEffect(() => {
    if (open) surfaceHost.removeAttribute("aria-hidden");
    else surfaceHost.setAttribute("aria-hidden", "true");
  }, [open, surfaceHost]);
  const lastHeight = useRef(storedHeight());
  const layout = useDefaultLayout({
    id: LAYOUT_ID_DOCK,
    panelIds: ["workspace", "terminal"],
    storage,
    onlySaveAfterUserInteractions: true,
  });

  useEffect(() => {
    if (open && presentation === "drawer") {
      panelRef.current?.resize(lastHeight.current);
    } else {
      panelRef.current?.collapse();
    }
  }, [open, presentation, panelRef]);

  return (
    <Group
      orientation="vertical"
      defaultLayout={layout.defaultLayout}
      onLayoutChanged={(next, meta) => {
        layout.onLayoutChanged(next, meta);
        // Layout values are percentages. Persist a pixel value only after a direct resize so
        // initial layout/collapse callbacks cannot erase the user's last drawer height.
        if (meta.isUserInteraction) {
          const size = panelRef.current?.getSize().inPixels ?? 0;
          if (size >= 120) {
            lastHeight.current = size;
            storage?.setItem(HEIGHT_KEY, String(size));
          }
        }
      }}
      className="min-h-0 flex-1"
    >
      <Panel id="workspace" defaultSize="75%" minSize="60px" className="flex min-h-0 min-w-0 flex-col">
        {children}
      </Panel>
      {open && presentation === "drawer" && (
        <Separator className="h-1 shrink-0 bg-base-300 transition-colors hover:bg-primary" />
      )}
      <Panel
        id="terminal"
        panelRef={panelRef}
        defaultSize="25%"
        minSize="120px"
        collapsedSize="0px"
        collapsible
        className="flex min-h-0 min-w-0 flex-col"
      >
        <div ref={drawerHost} className="flex min-h-0 flex-1 flex-col" />
        {createPortal(
          <>
            {expanded && (
              <div className="flex shrink-0 items-center justify-between px-2 py-1 text-xs">
                {tr("titleBar.terminal")}
                <button type="button" className="btn btn-xs btn-ghost" onClick={onCollapse}>
                  {tr("terminalDrawer.restoreOriginalSizeAltM")}
                </button>
              </div>
            )}
            <ExplorerTerminalPanel
              workspace={workspace}
              workspaces={workspaces}
              workspaceTransition={workspaceTransition}
              shell={shell}
              open={open}
              onClose={onClose}
            />
          </>,
          surfaceHost,
        )}
      </Panel>
    </Group>
  );
}
