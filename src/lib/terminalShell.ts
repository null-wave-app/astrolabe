/**
 * 埋め込みターミナルで使うシェル（"cmd" | "bash"(git-bash) | "powershell" | "sh"）を
 * localStorage に永続化する軽量ヘルパ。repoTabsPosition.ts と同じ形（pure / framework-agnostic）。
 * バックエンド `run_command` に渡す `shell` 引数の値そのもの。
 */

const STORAGE_KEY = "gitgui.terminalShell";

export type TerminalShell = "cmd" | "bash" | "powershell" | "sh";

export interface TerminalShellOption {
  value: TerminalShell;
  label: string;
}

/** Returns a testable platform-specific default. */
export function defaultTerminalShell(platform = currentPlatform()): "cmd" | "sh" {
  return /win/i.test(platform) ? "cmd" : "sh";
}

function currentPlatform(): string {
  if (typeof navigator === "undefined") return "";
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  return nav.userAgentData?.platform || navigator.platform || navigator.userAgent || "";
}

/** Shell choices shared by the global settings and each terminal tab. */
export function getTerminalShellOptions(platform = currentPlatform()): TerminalShellOption[] {
  return /win/i.test(platform)
    ? [
        { value: "cmd", label: "cmd" },
        { value: "bash", label: "Git Bash" },
        { value: "powershell", label: "PowerShell" },
      ]
    : [{ value: "sh", label: "sh" }];
}

/** Keeps a persisted Windows-only value from launching `cmd /C` on Unix. */
export function normalizeTerminalShell(
  shell: string | null | undefined,
  platform = currentPlatform(),
): TerminalShell {
  const isWindows = /win/i.test(platform);
  if (isWindows) {
    return shell === "bash" || shell === "powershell" || shell === "cmd" ? shell : "cmd";
  }
  return shell === "bash" || shell === "sh" ? shell : "sh";
}

export function getTerminalShell(): string {
  const platform = currentPlatform();
  if (typeof localStorage !== "undefined") {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (typeof stored === "string" && stored.length > 0) return normalizeTerminalShell(stored, platform);
  }
  return defaultTerminalShell(platform);
}

export function setTerminalShell(shell: string): string {
  if (typeof localStorage !== "undefined") {
    localStorage.setItem(STORAGE_KEY, shell);
  }
  return shell;
}
