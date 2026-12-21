import { tr } from "./i18n";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";

const STORAGE_KEY = "gitgui.uiScale";

function clamp(value: number): number {
  return Number.isFinite(value) ? Math.max(0.5, Math.min(3, value)) : 1;
}

export function getUiScale(): number {
  if (typeof localStorage === "undefined") return 1;
  return clamp(Number.parseFloat(localStorage.getItem(STORAGE_KEY) ?? "1"));
}

// Only one native request in flight. A wheel burst can replace the pending value.
let pending: number | undefined;
let applying = false;
async function applyZoom(scale: number) {
  if (!isTauri()) {
    document.documentElement.style.zoom = String(scale);
    return;
  }
  pending = scale;
  if (applying) return;
  applying = true;
  try {
    while (pending !== undefined) {
      const next = pending;
      pending = undefined;
      try {
        await getCurrentWebview().setZoom(next);
      } catch (error) {
        console.error(tr("uiScale.couldNotChangeTheWebviewZoom"), error);
      }
    }
  } finally {
    applying = false;
  }
}

export function setUiScale(value: number): number {
  const scale = clamp(value);
  if (typeof localStorage !== "undefined") localStorage.setItem(STORAGE_KEY, String(scale));
  if (typeof document !== "undefined") void applyZoom(scale);
  return scale;
}

export function initUiScale(): number {
  return setUiScale(getUiScale());
}
