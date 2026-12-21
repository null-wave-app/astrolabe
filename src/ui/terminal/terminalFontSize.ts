export const DEFAULT_TERMINAL_FONT_SIZE = 12;
export const MIN_TERMINAL_FONT_SIZE = 9;
export const MAX_TERMINAL_FONT_SIZE = 24;
export const TERMINAL_FONT_SIZE_STEP = 1;

const STORAGE_KEY = "gitgui.terminalFontSize";

function clamp(value: number): number {
  return Math.max(MIN_TERMINAL_FONT_SIZE, Math.min(MAX_TERMINAL_FONT_SIZE, Math.round(value)));
}

function readStoredFontSize(): number {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const stored = raw?.trim() ? Number(raw) : NaN;
    return Number.isFinite(stored) ? clamp(stored) : DEFAULT_TERMINAL_FONT_SIZE;
  } catch {
    return DEFAULT_TERMINAL_FONT_SIZE;
  }
}

let currentFontSize = readStoredFontSize();

export function getTerminalFontSize(): number {
  return currentFontSize;
}

export function setTerminalFontSize(value: number): number {
  if (!Number.isFinite(value)) return currentFontSize;
  const next = clamp(value);
  if (next === currentFontSize) return currentFontSize;
  currentFontSize = next;
  try {
    localStorage.setItem(STORAGE_KEY, String(currentFontSize));
  } catch {
    // Private/restricted webviews may not expose storage; keep the module value.
  }
  return currentFontSize;
}

export function adjustTerminalFontSize(delta: number): number {
  if (delta === 0) return currentFontSize;
  return setTerminalFontSize(currentFontSize + Math.sign(delta) * TERMINAL_FONT_SIZE_STEP);
}
