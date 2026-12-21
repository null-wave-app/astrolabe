import { tr } from "../../lib/i18n";
import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { invoke } from "@tauri-apps/api/core";
import { isGitError } from "../../domain/errors";
import { createLatestSerialQueue } from "../../lib/latestSerialQueue";
import { samePath } from "../../lib/path";
import { activeTab } from "../../lib/workspaceKind";
import { tabId, tabKind, tabPath, type WorkspaceKind } from "../../lib/workspaceTab";
import { workspace } from "../../services";
import { useAppStore } from "../../store/app";
import { pushRecentRepo } from "../../store/recentRepos";
import { clearRepoQueriesBeforeReveal } from "./queries";

export interface PathInfo { path: string; kind: WorkspaceKind; parentRepo?: string | null }
interface NativePathInfo {
  inputPath: string;
  kind: "gitRoot" | "repositorySubdir" | "nonRepository" | "singleFile";
  parentRepo?: string | null;
}

// Rust canonicalize on Windows returns a verbatim path. Shells, Git and old tabs
// use ordinary drive paths or UNC paths.
export function displayPath(path: string) {
  return path.replace(/^\\\\\?\\UNC\\/i, "\\\\").replace(/^\\\\\?\\(?=[A-Za-z]:\\)/, "");
}
export async function inspectPath(path: string): Promise<PathInfo> {
  const info = await invoke<NativePathInfo>("inspect_workspace", { path });
  return {
    path: displayPath(info.inputPath),
    kind: info.kind === "gitRoot" ? "repo" : info.kind === "singleFile" ? "file" : "folder",
    parentRepo: info.parentRepo ? displayPath(info.parentRepo) : null,
  };
}

const queue = createLatestSerialQueue<string>();
export const cancelWorkspaceOpen = () => queue.cancel();
export type OpenWorkspace = (path: string, mode?: "auto" | "tab" | "folder" | "init" | "create") => Promise<boolean>;

export function useOpenWorkspace(): OpenWorkspace {
  const qc = useQueryClient();
  return useCallback<OpenWorkspace>(async (input, mode = "auto") => {
    let success = false;
    await queue.enqueue(input, async (value, latest) => {
      const state = useAppStore.getState();
      const previous = activeTab(state);
      try {
        const raw = tabPath(value);
        const info = mode === "tab" && tabKind(value) === "repo"
          ? { path: raw, kind: "repo" as const, parentRepo: null }
          : await inspectPath(raw);
        if (!latest()) return;
        const kind = mode === "folder" || tabKind(value) === "folder" ? "folder" : info.kind;
        if (kind === "folder" && info.kind === "file") throw new Error(tr("folderSidebar.folderNotFound"));
        // Nested repositories require a separate confirmation in FolderSidebar.
        const initialize = mode === "init" ||
          (mode === "create" && info.kind === "folder" && !info.parentRepo);
        let id = tabId(kind, info.path);
        if (!initialize && !state.repoTransitionPath && samePath(previous, id)) {
          pushRecentRepo(previous!);
          success = true;
          return;
        }
        if (initialize || kind === "repo") {
          if (!initialize && mode === "tab") {
            state.setRepoTransitionPath(id);
            state.setRepoPath(id);
          }
          const repo = initialize && info.kind !== "repo"
            ? await workspace.init(info.path) : await workspace.openRepo(info.path);
          if (!latest()) return;
          id = repo.path;
          if (initialize && previous && tabKind(previous) === "folder" && samePath(tabPath(previous), raw)) {
            const group = state.tabGroupAssignments[previous];
            const assignments = { ...state.tabGroupAssignments };
            delete assignments[previous];
            if (group) assignments[id] = group;
            state.applyTabDnd(state.repoTabs.filter((p) => !samePath(p, id)).map((p) => p === previous ? id : p), assignments);
          }
          clearRepoQueriesBeforeReveal(qc, id);
        }
        state.setRepoPath(id);
        state.setRepoTransitionPath(null);
        pushRecentRepo(id);
        success = true;
      } catch (err) {
        if (!latest()) return;
        if (state.repoTransitionPath || useAppStore.getState().repoTransitionPath) {
          const retained = await workspace.currentRepo().catch(() => null);
          if (!latest()) return;
          state.setRepoPath(previous && tabKind(previous) !== "repo" ? previous : retained?.path ?? null);
          clearRepoQueriesBeforeReveal(qc, retained?.path ?? null);
        }
        state.setRepoTransitionPath(null);
        state.setLastError(isGitError(err) ? err : { kind: "unknown", message: String(err) });
      }
    });
    return success;
  }, [qc]);
}
