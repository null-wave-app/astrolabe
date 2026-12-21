import { tr } from "../../lib/i18n";
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { inspectPath, useOpenWorkspace } from "../hooks/useOpenWorkspace";
import { WorkspaceToggle } from "../sidebar/RefSidebar";
import { basename } from "../../lib/path";

export function FolderSidebar({ path }: { path: string }) {
  const open = useOpenWorkspace();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const { data, isError } = useQuery({
    queryKey: ["workspacePath", path],
    queryFn: () => inspectPath(path),
    retry: false,
  });
  useEffect(() => {
    if (!confirming) return;
    const cancel = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) setConfirming(false);
    };
    window.addEventListener("keydown", cancel);
    return () => window.removeEventListener("keydown", cancel);
  }, [confirming, busy]);
  return (
    <div className="min-h-0 overflow-auto">
      <WorkspaceToggle folder />
      <div className="mx-2 mt-3 flex flex-col gap-1 border-t border-base-300 pt-3 text-xs">
        <div className="truncate px-1 pb-1 font-semibold" title={path}>{basename(path)}</div>
        {isError && <p className="text-error">{tr("folderSidebar.folderNotFound")}</p>}
        {data?.kind === "repo" ? (
          <button className="btn btn-sm btn-ghost justify-start" onClick={() => void open(path)}>{tr("folderSidebar.openAsRepository")}</button>
        ) : data && <>
          {data.parentRepo && <button type="button" className="btn btn-sm btn-ghost justify-start"
            title={data.parentRepo} onClick={() => void open(data.parentRepo!)}>{tr("folderSidebar.openParentRepository")}</button>}
          <button type="button" className="btn btn-sm btn-ghost justify-start" onClick={() => setConfirming(true)}>{tr("folderSidebar.initializeGitRepository")}</button>
        </>}
      </div>
      {confirming && <div className="modal modal-open" role="dialog" aria-modal="true" aria-label={tr("folderSidebar.initializeGitRepository")}>
        <div className="modal-box">
          <h3 className="font-bold">{tr("folderSidebar.startGitManagementInThisFolder")}</h3>
          <p className="my-3 break-all font-mono text-xs">{path}</p>
          <p className="text-sm">{tr("folderSidebar.createARepositoryWithGitInit")}</p>
          {data?.parentRepo && <p className="mt-2 text-sm text-warning">{tr("folderSidebar.thisWillCreateASeparateRepository")}</p>}
          <div className="modal-action">
            <button autoFocus className="btn btn-sm" disabled={busy} onClick={() => setConfirming(false)}>{tr("confirmDialog.cancel")}</button>
            <button className="btn btn-sm btn-primary" disabled={busy} onClick={async () => {
              setBusy(true);
              await open(path, "init");
              setBusy(false);
              setConfirming(false);
            }}>{tr("folderSidebar.initializeGitRepository")}</button>
          </div>
        </div>
      </div>}
    </div>
  );
}
