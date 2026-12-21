import { useEffect } from "react";
import { useAppStore } from "../../store/app";

export function useTerminalHotkey() {
  useEffect(() => {
    let returnTo: HTMLElement | null = null;
    let restoreFrame = 0;
    const unsubscribe = useAppStore.subscribe((state, previous) => {
      if (state.terminalOpen === previous.terminalOpen) return;
      cancelAnimationFrame(restoreFrame);
      if (state.terminalOpen) {
        // Remember the editor/input before React hides the current page.
        returnTo = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      } else {
        restoreFrame = requestAnimationFrame(() => {
          const active = document.activeElement;
          if (active instanceof HTMLElement && active !== document.body &&
              !active.closest("[data-terminal-panel]") && active.getClientRects().length) return;
          const destination = returnTo?.isConnected && returnTo !== document.body && returnTo.getClientRects().length
            ? returnTo : document.querySelector<HTMLButtonElement>("[data-terminal-toggle]");
          destination?.focus({ preventScroll: true });
        });
      }
    });
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.isComposing) return;
      if (event.key !== "@" && !(event.code === "Digit2" && event.shiftKey)) return;
      const state = useAppStore.getState();
      if ((!state.repoPath && !state.localTab?.startsWith("folder:")) || state.branchSwitching || document.querySelector("dialog[open], .modal.modal-open")) return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) state.toggleTerminal();
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      unsubscribe();
      cancelAnimationFrame(restoreFrame);
      window.removeEventListener("keydown", onKey, true);
    };
  }, []);
}
