import { useAppStore } from "../store/app";
import { tabKind, tabRoot } from "./workspaceTab";

type Selection = { localTab?: string | null; repoPath: string | null };
export const activeTab = (s: Selection) => s.localTab ?? s.repoPath;
export const workspaceRoot = (s: Selection) => s.localTab ? tabRoot(s.localTab) : s.repoPath;
export function getWorkspaceRoot() { return workspaceRoot(useAppStore.getState()); }
export function useWorkspaceRoot() { return useAppStore(workspaceRoot); }
export function useWorkspaceKind() {
  const tab = useAppStore(activeTab);
  return tab ? tabKind(tab) : null;
}
