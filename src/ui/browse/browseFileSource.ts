import { createContext, useMemo } from "react";
import type { ContentRef, DirEntry, FileContent, SpreadsheetModel } from "../../domain/diff";
import { workspace } from "../../services";
import { createLocalFileSource } from "../../services/localFiles";
import { useWorkspaceKind, useWorkspaceRoot } from "../../lib/workspaceKind";

/**
 * Read-only data needed by the Browse explorer and its viewers.
 *
 * Git comparisons retain their ContentRef. A folder or standalone file uses
 * an explicit filesystem root and a separate cache namespace.
 */
export interface BrowseFileSource {
  /** Stable identity for this source's data (used to isolate React Query caches). */
  readonly cacheKey: string | null;
  listDir(relPath: string): Promise<DirEntry[]>;
  listFiles(): Promise<string[]>;
  browseListFiles(): Promise<string[]>;
  fileSize(path: string, ref: ContentRef): Promise<number>;
  fileContent(path: string, ref: ContentRef): Promise<FileContent>;
  fileContentForceText(path: string, ref: ContentRef): Promise<FileContent>;
  fileDataUrl(path: string, ref: ContentRef): Promise<string | null>;
  filePsdBytes(path: string, ref: ContentRef): Promise<ArrayBuffer>;
  spreadsheetPart(path: string, ref: ContentRef, part: string, signal?: AbortSignal): Promise<string | null>;
  spreadsheetModel(path: string, ref: ContentRef, signal?: AbortSignal): Promise<SpreadsheetModel>;
}

/** Keep the current Git query keys byte-for-byte compatible, while allowing a
 * folder-backed source to avoid reusing a cached Git response for the same path. */
export function browseQueryKey(key: readonly unknown[], source: BrowseFileSource): readonly unknown[] {
  return source.cacheKey ? [...key, source.cacheKey] : key;
}

/** The existing Git/worktree implementation used by Browse by default. */
export const gitBrowseFileSource: BrowseFileSource = {
  cacheKey: null,
  listDir: (relPath) => workspace.browseListDir(relPath),
  listFiles: () => workspace.listFiles(),
  browseListFiles: () => workspace.browseListFiles(),
  fileSize: (path, ref) => workspace.fileSize(path, ref),
  fileContent: (path, ref) => workspace.fileContent(path, ref),
  fileContentForceText: (path, ref) => workspace.fileContentForceText(path, ref),
  fileDataUrl: (path, ref) => workspace.fileDataUrl(path, ref),
  filePsdBytes: (path, ref) => workspace.filePsdBytes(path, ref),
  spreadsheetPart: (path, ref, part, signal) => workspace.spreadsheetPart(path, ref, part, signal),
  spreadsheetModel: (path, ref, signal) => workspace.spreadsheetModel(path, ref, signal),
};

// The spreadsheet grid also loads images lazily inside shared diff/detail components.
export const SpreadsheetSourceContext = createContext(gitBrowseFileSource);

/** Select the filesystem source for the current workspace. Explicit sources are
 * retained for tests and the Git diff surfaces; Browse itself can therefore be
 * mounted without knowing whether the active workspace is a repository. */
export function useBrowseFileSource(explicit?: BrowseFileSource): BrowseFileSource {
  const kind = useWorkspaceKind();
  const root = useWorkspaceRoot();
  return useMemo(() => {
    if (explicit) return explicit;
    if (kind === "folder" || kind === "file") return root ? createLocalFileSource(root) : gitBrowseFileSource;
    return gitBrowseFileSource;
  }, [explicit, kind, root]);
}
