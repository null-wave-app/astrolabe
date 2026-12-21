/** How the embedded terminal is presented. Kept separate from `terminalOpen`: a user can
 * change the preference without unexpectedly opening or closing an existing session. */
export type TerminalPresentation = "drawer" | "page";

const STORAGE_KEY = "gitgui.terminalPresentation";

export function getTerminalPresentation(): TerminalPresentation {
  if (typeof localStorage === "undefined") return "drawer";
  return localStorage.getItem(STORAGE_KEY) === "page" ? "page" : "drawer";
}

export function setTerminalPresentation(value: TerminalPresentation): TerminalPresentation {
  if (typeof localStorage !== "undefined") localStorage.setItem(STORAGE_KEY, value);
  return value;
}
