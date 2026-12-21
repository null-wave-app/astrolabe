import type { DiffSpec, FileDiff } from "../../domain/diff";
import type { WorkspaceService } from "../../services";

// diffFiles uses --name-status, so even text files have no hunks in the list.
export function loadComparison(
  service: Pick<WorkspaceService, "diff" | "diffFiles">,
  spec: DiffSpec,
  search: boolean,
  signal: AbortSignal,
) {
  return search ? service.diff(spec, signal) : service.diffFiles(spec, signal);
}

export function matchesPatch(file: FileDiff, matches: (line: string) => boolean) {
  return file.hunks.some(hunk => hunk.lines.some(line => matches(line.content)));
}
