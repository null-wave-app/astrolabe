/** The directory and context a terminal session belongs to. */
export type TerminalWorkspaceKind = "repo" | "folder";

export interface TerminalWorkspace {
  kind: TerminalWorkspaceKind;
  path: string;
}

/** Stable identity for mounted sessions; the kind is intentional. */
export function terminalWorkspaceKey(workspace: TerminalWorkspace): string {
  return `${workspace.kind}:${workspace.path}`;
}

export function terminalWorkspaceFromRepoPath(path: string | null): TerminalWorkspace | null {
  return path ? { kind: "repo", path } : null;
}

export function terminalWorkspaceLabel(workspace: TerminalWorkspace): string {
  const parts = workspace.path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || workspace.path;
}
