/** Lightweight startup marks for diagnosing native/webview and React startup cost.
 *
 * The marks are kept in memory only and are exposed on window so they can be read from
 * DevTools without adding a persistent telemetry path. `performance.timeOrigin` lets a
 * native timestamp (when supplied by the Tauri command) be compared with these marks.
 */
export interface StartupTimingState {
  timeOrigin: number;
  marks: Record<string, number>;
  details: Record<string, unknown>;
}

declare global {
  interface Window {
    __astrolabeStartupTiming?: StartupTimingState;
  }
}

function state(): StartupTimingState {
  if (typeof window === "undefined") {
    return { timeOrigin: 0, marks: {}, details: {} };
  }
  return (window.__astrolabeStartupTiming ??= {
    timeOrigin: performance.timeOrigin,
    marks: {},
    details: {},
  });
}

/** Mark milliseconds since navigation start and return the same value. */
export function markStartup(name: string, detail?: Record<string, unknown>): number {
  if (typeof performance === "undefined") return 0;
  const at = performance.now();
  const current = state();
  current.marks[name] = at;
  if (detail) current.details[name] = detail;
  try {
    performance.mark(`astrolabe:${name}`);
  } catch {
    // Performance marks are diagnostic only; never affect startup.
  }
  return at;
}

export function startupEpochMs(mark: number): number {
  return state().timeOrigin + mark;
}

export function startupState(): StartupTimingState | undefined {
  return typeof window === "undefined" ? undefined : window.__astrolabeStartupTiming;
}
