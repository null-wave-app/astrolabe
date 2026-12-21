import { tr } from "./i18n";
import { basename } from "./path";

export type WorkspaceKind = "repo" | "folder" | "file";

// Existing persisted repository paths remain valid. Local tab IDs never reach Git.
export function tabId(kind: WorkspaceKind, path: string) {
  return kind === "repo" ? path : kind + ":" + path;
}
export function tabKind(id: string): WorkspaceKind {
  return id.startsWith("folder:") ? "folder" : id.startsWith("file:") ? "file" : "repo";
}
export function tabPath(id: string) {
  const kind = tabKind(id);
  return kind === "repo" ? id : id.slice(kind.length + 1);
}
export function tabRoot(id: string) {
  const path = tabPath(id);
  if (tabKind(id) !== "file") return path;
  const parent = path.slice(0, -basename(path).length);
  return /^(?:[A-Za-z]:)?[\\/]$/.test(parent) ? parent : parent.slice(0, -1);
}
export function tabTerminal(id: string) {
  const kind = tabKind(id);
  return kind === "file" ? [] : [{ kind, path: tabPath(id) }];
}
export function tabState(id: string | null) {
  const localTab = id && tabKind(id) !== "repo" ? id : null;
  return { repoPath: localTab ? null : id, localTab };
}
export const tabLabels = { repo: tr("workspaceTab.repository"), folder: tr("workspaceTab.folder"), file: tr("terms.files") };
