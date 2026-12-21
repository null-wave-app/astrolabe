import { invoke } from "@tauri-apps/api/core";

import type { DirEntry, FileContent, SpreadsheetModel } from "../domain/diff";
import type { GrepQuery, GrepResult } from "../domain/types";
import type { BrowseFileSource } from "../ui/browse/browseFileSource";

/** Filesystem-backed Browse source for a non-Git workspace. */
export interface LocalFileSource extends BrowseFileSource {
  readonly root: string;
  writeFile(path: string, content: string): Promise<void>;
  grep(query: GrepQuery, signal?: AbortSignal): Promise<GrepResult>;
}

let jobSequence = 0;

function invokeReadJob<T>(command: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
  const jobId = `${command}-${Date.now()}-${++jobSequence}`;
  const operation = invoke<T>(command, { ...args, jobId });
  if (!signal) return operation;
  return new Promise<T>((resolve, reject) => {
    const abort = () => {
      void invoke<void>("cancel_job", { jobId });
      reject(new DOMException("The operation was aborted", "AbortError"));
    };
    if (signal.aborted) { abort(); return; }
    signal.addEventListener("abort", abort, { once: true });
    operation.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

/**
 * The native `local_*` commands accept a canonical workspace root explicitly.
 * Keeping the root in this object prevents a workspace switch from ever reading
 * a path through a stale singleton.
 */
export function createLocalFileSource(root: string): LocalFileSource {
  const source: LocalFileSource = {
    cacheKey: `local:${root}`,
    root,
    listDir: (relPath) => invoke<DirEntry[]>("local_list_dir", { root, relPath }),
    listFiles: () => invoke<string[]>("local_list_files", { root }),
    browseListFiles: () => invoke<string[]>("local_list_files", { root }),
    fileSize: (path) => invoke<number>("local_file_size", { root, path }),
    fileContent: (path) => invoke<FileContent>("local_file_content", { root, path, forceText: false }),
    fileContentForceText: (path) => invoke<FileContent>("local_file_content", { root, path, forceText: true }),
    fileDataUrl: (path) => invoke<string | null>("local_file_data_url", { root, path }),
    filePsdBytes: (path) => invoke<ArrayBuffer>("local_file_psd_bytes", { root, path }),
    spreadsheetPart: (path, _ref, part, signal) => invokeReadJob<string | null>("local_spreadsheet_part", { root, path, partName: part }, signal),
    spreadsheetModel: (path, _ref, signal) => invokeReadJob<SpreadsheetModel>("local_spreadsheet_model", { root, path }, signal),
    writeFile: (path, content) => invoke<void>("local_write_file", { root, path, content }),
    grep: (query, signal) => invokeReadJob<GrepResult>("local_grep", { root, query }, signal),
  };
  return source;
}
