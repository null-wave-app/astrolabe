import { useEffect } from "react";

import { useAppStore } from "../../store/app";

const SCOPE = "[data-workspace-scope]";
const DIRECTIONS = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
} as const;

type Direction = keyof typeof DIRECTIONS;

function neighbor(from: HTMLElement, scopes: HTMLElement[], direction: Direction) {
  const source = from.getBoundingClientRect();
  const [dx, dy] = DIRECTIONS[direction];
  let closest: HTMLElement | undefined;
  let bestScore = Infinity;
  for (const scope of scopes) {
    if (scope === from) continue;
    const target = scope.getBoundingClientRect();
    const horizontal = dx !== 0;
    const centerOffset = horizontal
      ? (target.left + target.right - source.left - source.right) * dx
      : (target.top + target.bottom - source.top - source.bottom) * dy;
    const beyondEdge = horizontal
      ? (dx > 0 ? target.left > source.left : target.right < source.right)
      : (dy > 0 ? target.top > source.top : target.bottom < source.bottom);
    if (!beyondEdge || centerOffset <= 0) continue;
    const gap = horizontal
      ? Math.max(0, dx > 0 ? target.left - source.right : source.left - target.right)
      : Math.max(0, dy > 0 ? target.top - source.bottom : source.top - target.bottom);
    const crossGap = horizontal
      ? Math.max(0, source.top - target.bottom, target.top - source.bottom)
      : Math.max(0, source.left - target.right, target.left - source.right);
    const score = gap * 2 + crossGap * 4 + centerOffset * 0.1;
    if (score < bestScore) {
      closest = scope;
      bestScore = score;
    }
  }
  return closest;
}

function visibleScopes() {
  const shown = [...document.querySelectorAll<HTMLElement>(SCOPE)].filter((scope) =>
    !scope.closest('[aria-hidden="true"], [inert]') && scope.getClientRects().length > 0,
  );
  return shown.filter((scope) => !shown.some((child) => child !== scope && scope.contains(child)));
}

function clearFocusOutline() {
  document.querySelector("[data-workspace-focused]")?.removeAttribute("data-workspace-focused");
}

export function focusWorkspaceScope(scope: HTMLElement, preferEntry = true) {
  const subscopes = visibleScopes().filter((child) => child !== scope && scope.contains(child));
  scope = subscopes.find((child) => child.querySelector("[data-workspace-selected]"))
    ?? subscopes.find((child) => child.querySelector("[data-workspace-entry]"))
    ?? subscopes[0]
    ?? scope;
  clearFocusOutline();
  scope.dataset.workspaceFocused = "";
  const selector = scope.dataset.workspaceScope === "terminal"
    ? ".xterm-helper-textarea"
    : '[data-workspace-entry="preferred"], [data-workspace-entry]';
  const entries = [...scope.querySelectorAll<HTMLElement>(selector)].filter((entry) =>
    entry.closest(SCOPE) === scope && entry.getClientRects().length > 0,
  );
  const entry = preferEntry ? entries.find((item) => item.dataset.workspaceEntry === "preferred" || item.hasAttribute("data-workspace-selected"))
    ?? entries.find((item) => item.hasAttribute("data-workspace-activate"))
    ?? entries[0] ?? scope : scope;
  entry.focus({ preventScroll: true });
  if (entry.hasAttribute("data-workspace-activate")) entry.click();
  entry.scrollIntoView?.({ block: "nearest" });
}

// If the preview was reached while its model was loading, finish the focus handoff
// when the text arrives. Never pull focus back once the user has left the preview.
export function focusWhenPreviewIsActive(editor: HTMLElement | null, focusEditor: () => void) {
  if (editor?.closest('[data-workspace-scope="preview"]') === document.activeElement) focusEditor();
}

export function focusWorkspacePage(scopeName: string) {
  const scopes = visibleScopes();
  const scope = scopes.find((entry) => entry.dataset.workspaceScope === scopeName)
    ?? scopes.map((entry) => entry.closest<HTMLElement>('[data-workspace-scope="staging"]'))
      .find((entry) => entry?.dataset.workspaceScope === scopeName)
    ?? scopes.find((entry) => entry.dataset.workspaceScope === "content");
  if (scope) focusWorkspaceScope(scope);
}

export function useWorkspaceFocus() {
  useEffect(() => {
    const focusChanged = (event: FocusEvent) => {
      const outlined = document.querySelector("[data-workspace-focused]");
      if (event.target instanceof Node && !outlined?.contains(event.target)) clearFocusOutline();
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (!event.ctrlKey || !event.shiftKey || event.altKey || event.metaKey || event.isComposing
          || !Object.prototype.hasOwnProperty.call(DIRECTIONS, event.key)) return;
      if (useAppStore.getState().branchSwitching || document.querySelector("dialog[open], .modal.modal-open")) return;
      const active = document.activeElement;
      // Plain Ctrl+Arrow is always native word navigation and never reaches this
      // handler. Ctrl+Shift+Arrow is the workspace binding; text inputs and Monaco
      // retain their own selection behavior, while xterm remains routable.
      if (active?.closest("input, textarea, select, [contenteditable], .monaco-editor")
          && !active.closest(".xterm")) return;
      const scopes = visibleScopes();
      const current = active?.closest<HTMLElement>(SCOPE);
      const destination = current && scopes.includes(current)
        ? neighbor(current, scopes, event.key as Direction)
        : scopes.find((scope) => ["unstaged", "staged", "conflicted", "staging", "history", "explorer", "content"].includes(scope.dataset.workspaceScope ?? "")) ?? scopes[0];
      if (!destination) return;
      event.preventDefault();
      event.stopPropagation();
      focusWorkspaceScope(destination);
    };

    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("focusin", focusChanged);
    window.addEventListener("pointerdown", clearFocusOutline, true);
    return () => {
      clearFocusOutline();
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("focusin", focusChanged);
      window.removeEventListener("pointerdown", clearFocusOutline, true);
    };
  }, []);
}
