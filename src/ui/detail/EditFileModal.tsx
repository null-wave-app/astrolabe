import { tr } from "../../lib/i18n";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { workspace } from "../../services";
import type { ISelection } from "monaco-editor";
import type { ContentRef, FileContent } from "../../domain/diff";
import { MonacoDiffSurface } from "../../surfaces/MonacoDiffSurface";
import { useAppStore } from "../../store/app";
import { useGitErrorHandler } from "../hooks/useGitError";
import { invalidateRepoQueries } from "../hooks/queries";
import { emptyFileContent } from "../diff/diffTarget";
import { useWorkspaceRoot, useWorkspaceKind } from "../../lib/workspaceKind";
import { useBrowseFileSource } from "../browse/browseFileSource";
import type { LocalFileSource } from "../../services/localFiles";

const WORKDIR_REF: ContentRef = { kind: "workdir" };
const INDEX_REF: ContentRef = { kind: "index" };

// The edit session owns the modified Monaco model. Refetches refresh previews and
// Git status while the model retains its draft, cursor and undo history.
export function EditFileModal() {
  const open = useAppStore((s) => s.editFileOpen);
  const path = useAppStore((s) => s.editFilePath);
  const repoPath = useWorkspaceRoot();
  const selection = useAppStore((s) => s.editFileSelection);
  if (!open || !path) return null;
  return <EditFileSession key={JSON.stringify([repoPath, path])} path={path} repoPath={repoPath} selection={selection} />;
}

function EditFileSession({ path, repoPath, selection }: {
  path: string;
  repoPath: string | null;
  selection: ISelection | null;
}) {
  const closeEditFile = useAppStore((s) => s.closeEditFile);
  const diffViewMode = useAppStore((s) => s.diffViewMode);
  const qc = useQueryClient();
  const onError = useGitErrorHandler();
  const workspaceKind = useWorkspaceKind();
  const fileSource = useBrowseFileSource();

  const dialogRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const surfaceRef = useRef<MonacoDiffSurface | null>(null);
  const initialized = useRef(false);
  const saving = useRef(false);
  const [sideBySide, setSideBySide] = useState(diffViewMode === "sideBySide");
  const [ready, setReady] = useState(false);
  const [saveMessage, setSaveMessage] = useState("");

  // 右（編集する側）= 作業ツリーの現在内容。
  const modifiedQuery = useQuery({
    queryKey: ["fileContent", repoPath, path, WORKDIR_REF, fileSource.cacheKey],
    queryFn: () => fileSource.fileContent(path, WORKDIR_REF),
    refetchOnMount: "always",
  });

  // 左（ベースライン / 読み取り専用）= index (stage 0)。未追跡ファイル等で取得に失敗したら
  // 空ファイルにフォールバックする（左側が空 = 全行追加として表示される）。
  const originalQuery = useQuery<FileContent>({
    queryKey: ["fileContent", repoPath, path, INDEX_REF, fileSource.cacheKey],
    refetchOnMount: "always",
    queryFn: async () => {
      try {
        // Standalone folders have no index baseline. Use the current document on
        // both sides so opening Edit starts as a clean file, not as all-added.
        if (workspaceKind !== "repo") return await fileSource.fileContent(path, WORKDIR_REF);
        return await workspace.fileContent(path, INDEX_REF);
      } catch {
        return emptyFileContent(path);
      }
    },
  });

  useEffect(() => {
    const surface = new MonacoDiffSurface();
    surfaceRef.current = surface;
    if (containerRef.current) surface.mount(containerRef.current);
    dialogRef.current?.focus();
    return () => {
      surface.dispose();
      surfaceRef.current = null;
      initialized.current = false;
    };
  }, []);

  useEffect(() => {
    surfaceRef.current?.setSideBySide(sideBySide);
  }, [sideBySide]);

  useEffect(() => {
    const surface = surfaceRef.current;
    const original = originalQuery.data;
    const modified = modifiedQuery.data;
    if (!surface || initialized.current || modifiedQuery.isError || !original || !modified ||
        originalQuery.isFetching || modifiedQuery.isFetching) return;
    // 保存後の再取得でモデルを作り直すと、編集中の内容・選択範囲・Undo 履歴が失われる。
    initialized.current = true;
    surface.showDiff(original, modified, { editableModified: true, hideUnchangedRegions: false });
    if (original.omitted || original.isBinary || modified.omitted || modified.isBinary) return;
    surface.setConflictHighlight(true);
    surface.onModifiedChange(() => setSaveMessage(""));
    setReady(true);
  }, [originalQuery.data, modifiedQuery.data, originalQuery.isFetching, modifiedQuery.isFetching, modifiedQuery.isError]);

  useEffect(() => {
    if (!ready) return;
    const frame = requestAnimationFrame(() => {
      const surface = surfaceRef.current;
      if (selection) surface?.setSelection(selection);
      surface?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [ready, selection]);

  const saveMutation = useMutation({
    mutationFn: (content: string) => {
      if (workspaceKind !== "repo" && "writeFile" in fileSource) return (fileSource as LocalFileSource).writeFile(path, content);
      return workspace.writeFile(path, content);
    },
    onSuccess: (_result, content) => {
      invalidateRepoQueries(qc, repoPath);
      setSaveMessage(surfaceRef.current?.getModifiedValue() === content
        ? tr("editFileModal.saved")
        : tr("editFileModal.savedThereAreUnsavedEdits"));
    },
    onError,
    onSettled: () => { saving.current = false; },
  });

  const busy = saveMutation.isPending;
  const isLoading = !initialized.current && (modifiedQuery.isFetching || originalQuery.isFetching);
  const isError = modifiedQuery.isError && !initialized.current;

  const save = () => {
    if (!ready || saving.current || useAppStore.getState().branchSwitching) return;
    const content = surfaceRef.current?.getModifiedValue();
    if (content == null) return;
    saving.current = true;
    setSaveMessage("");
    saveMutation.mutate(content);
  };

  const close = () => {
    if (!saving.current) closeEditFile();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey ||
        event.nativeEvent.isComposing || event.key.toLowerCase() !== "s") return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) save();
  };

  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape" && !event.isComposing && !saving.current) closeEditFile();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [closeEditFile]);

  const modeButton = (mode: boolean, label: string) => {
    const active = sideBySide === mode;
    return (
      <button
        type="button"
        aria-pressed={active}
        className={`join-item btn btn-xs ${
          active ? "btn-primary" : "btn-ghost border border-base-300"
        }`}
        onClick={() => setSideBySide(mode)}
      >
        {label}
      </button>
    );
  };

  return (
    <div ref={dialogRef} className="modal modal-open" role="dialog" aria-modal="true"
      aria-label={tr("editFileModal.edit", path)} tabIndex={-1} onKeyDownCapture={handleKeyDown}>
      <div className="modal-box flex h-[90vh] max-h-[90vh] w-[95vw] max-w-[95vw] flex-col overflow-hidden p-0">
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-base-300 px-2 py-1 text-xs">
          <span className="min-w-0 flex-1 truncate opacity-80" title={path}>
            {tr("editFileModal.edit2")} {path}
          </span>

          {/* Inline / Side-by-side トグル（差分エディタの表示切り替え）。 */}
          <div className="join shrink-0">
            {modeButton(false, "Inline")}
            {modeButton(true, "Side-by-side")}
          </div>

          <button
            type="button"
            className="btn btn-circle btn-xs btn-neutral"
            aria-label={tr("browseSpreadsheetView.close")}
            title={tr("errorDetailModal.closeEsc")}
            disabled={busy}
            onClick={close}
          >
            ✕
          </button>
        </div>

        <div className="relative flex min-h-0 flex-1 flex-col">
          {isLoading && (
            <div className="absolute inset-0 flex items-center justify-center text-sm opacity-60">
              {tr("rawFileEditorCard.loading")}
            </div>
          )}
          {isError && (
            <div className="absolute inset-0 flex items-center justify-center text-sm text-error">
              {tr("editFileModal.failedToLoadFileContents")}
            </div>
          )}
          {/* MonacoDiffSurface.mount() は el.style.position を inline で "relative" に
              揃える（DiffSurfaceView と同じ）ため、ここは absolute/inset-0 ではなく
              flex-1 min-h-0 で実高さを確保する（% height の子要素が解決できるように）。 */}
          <div ref={containerRef} className="relative min-h-0 flex-1" />
        </div>

        <div className="flex shrink-0 items-center justify-end gap-2 border-t border-base-300 px-2 py-1.5">
          <span role="status" className={`mr-auto text-xs ${saveMutation.isError ? "text-error" : "text-success"}`}>
            {saveMutation.isError ? tr("editFileModal.couldNotSave") : saveMessage}
          </span>
          <button type="button" className="btn btn-xs btn-ghost" disabled={busy} onClick={close}>
            {tr("browseSpreadsheetView.close")}
          </button>
          <button
            type="button"
            className="btn btn-xs btn-primary"
            title={tr("editFileModal.saveCtrlS")}
            disabled={busy || !ready}
            onClick={save}
          >
            {busy ? tr("editFileModal.saving") : tr("gitSettingsTab.save")}
          </button>
        </div>
      </div>
      <div className="modal-backdrop" onClick={close} />
    </div>
  );
}
