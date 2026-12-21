import { useAppStore } from "../store/app";

function changeZoom(direction: -1 | 0 | 1) {
  const { uiScale, setUiScale } = useAppStore.getState();
  const percent = direction === 0 ? 100 : Math.round(uiScale * 100) + direction * 5;
  const next = Math.min(300, Math.max(50, percent)) / 100;
  if (next !== uiScale) setUiScale(next);
}

export function installUiZoomShortcuts() {
  function wheel(event: WheelEvent) {
    if (!event.ctrlKey || event.altKey || event.shiftKey || event.metaKey || event.defaultPrevented || !event.deltaY) return;
    const target = event.target;
    if (target instanceof Element && target.closest(".xterm-host, [data-image-zoom]")) return;
    event.preventDefault();
    event.stopPropagation();
    changeZoom(event.deltaY < 0 ? 1 : -1);
  }
  function key(event: KeyboardEvent) {
    if (!event.ctrlKey || event.altKey || event.metaKey || event.isComposing || event.defaultPrevented) return;
    if (event.shiftKey && event.key !== "+") return;
    const direction = event.key === "+" || event.key === "=" ? 1 :
      event.key === "-" ? -1 : event.key === "0" ? 0 : null;
    if (direction === null) return;
    event.preventDefault();
    event.stopPropagation();
    changeZoom(direction);
  }
  window.addEventListener("wheel", wheel, { capture: true, passive: false });
  window.addEventListener("keydown", key, true);
  return () => {
    window.removeEventListener("wheel", wheel, true);
    window.removeEventListener("keydown", key, true);
  };
}
