import { useEffect, useState } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { isTauri } from "@tauri-apps/api/core";
import { useAppStore } from "../../store/app";
import { useOpenWorkspace } from "./useOpenWorkspace";

// Native file drops own the platform drag target in WebView2. Keep internal
// reordering on pointer events, reusing the tab and column hit-testing logic.
export function installReorderPointer() {
  let finish: (() => void) | undefined;
  function start(down: PointerEvent) {
    if (down.button !== 0 || !down.isPrimary || !(down.target instanceof Element)) return;
    if (down.target.closest("button,input,textarea,select,[data-resize-handle]")) return;
    const source = down.target.closest<HTMLElement>("[data-reorder]");
    if (!source) return;
    finish?.();
    // Leave click and keyboard focus intact until the drag threshold is crossed.
    let transfer: DataTransfer | undefined;
    const send = (target: Element, name: string, e: PointerEvent) =>
      target.dispatchEvent(new DragEvent(name, { bubbles: true, cancelable: true,
        dataTransfer: transfer, clientX: e.clientX, clientY: e.clientY }));
    const hit = (e: PointerEvent) => document.elementFromPoint(e.clientX, e.clientY)
      ?.closest<HTMLElement>("[data-reorder-target]");
    const move = (e: PointerEvent) => {
      if (e.pointerId !== down.pointerId) return;
      if (!transfer) {
        if (Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) < 5) return;
        transfer = new DataTransfer();
        source.setPointerCapture?.(down.pointerId);
        send(source, "dragstart", e);
        source.classList.add("opacity-50");
        document.getSelection()?.removeAllRanges();
      }
      e.preventDefault();
      const target = hit(e);
      if (target && target.dataset.reorderTarget === source.dataset.reorder) {
        send(target, "dragover", e);
        target.scrollIntoView?.({ block: "nearest", inline: "nearest" });
      }
    };
    const suppressClick = (event: MouseEvent) => { event.preventDefault(); event.stopImmediatePropagation(); };
    const end = () => {
      if (transfer) {
        source.classList.remove("opacity-50");
        send(source, "dragend", down);
        if (source.hasPointerCapture?.(down.pointerId)) source.releasePointerCapture(down.pointerId);
        window.addEventListener("click", suppressClick, true);
        setTimeout(() => window.removeEventListener("click", suppressClick, true), 0);
      }
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerup", drop, true);
      window.removeEventListener("pointercancel", end);
      window.removeEventListener("blur", end);
      window.removeEventListener("keydown", escape, true);
      finish = undefined;
    };
    const escape = (e: KeyboardEvent) => { if (e.key === "Escape") end(); };
    const drop = (e: PointerEvent) => {
      if (e.pointerId !== down.pointerId) return;
      const target = hit(e);
      if (transfer && target && target.dataset.reorderTarget === source.dataset.reorder) send(target, "drop", e);
      end();
    };
    finish = end;
    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", drop, true);
    window.addEventListener("pointercancel", end);
    window.addEventListener("blur", end);
    window.addEventListener("keydown", escape, true);
  }
  window.addEventListener("pointerdown", start, true);
  return () => { finish?.(); window.removeEventListener("pointerdown", start, true); };
}

export function useWorkspaceDrop() {
  const [over, setOver] = useState(false);
  const open = useOpenWorkspace();
  useEffect(installReorderPointer, []);
  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    const off = getCurrentWebview().onDragDropEvent(({ payload }) => {
      if (disposed) return;
      const state = useAppStore.getState();
      const blocked = state.branchSwitching || state.repoTransitionPath ||
        (!state.repoOpenModalOpen && document.querySelector("dialog[open], .modal.modal-open"));
      setOver(!blocked && (payload.type === "enter" || payload.type === "over"));
      if (blocked || payload.type !== "drop") return;
      void (async () => {
        for (const path of payload.paths) {
          if (await open(path)) useAppStore.getState().setRepoOpenModalOpen(false);
        }
      })();
    });
    return () => { disposed = true; void off.then((unsubscribe) => unsubscribe()); };
  }, [open]);
  return over;
}
