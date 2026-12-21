import { isWindowsPlatform } from "../../lib/path";

/** Windows ConPTY delivers Esc+Enter to both prompts. A bare LF is ignored by Codex. */
export function getShiftEnterTerminalInput(event: KeyboardEvent, windows = isWindowsPlatform()): string | null {
  if (event.type !== "keydown" || event.key !== "Enter" || !event.shiftKey ||
      event.ctrlKey || event.altKey || event.metaKey || event.isComposing || event.keyCode === 229) {
    return null;
  }
  return windows ? "\x1b\r" : "\x1b[13;2u";
}
