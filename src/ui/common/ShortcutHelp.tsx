import { tr } from "../../lib/i18n";
import { useEffect, useRef } from "react";
import { useAppStore } from "../../store/app";

const shortcutGroups = [
  {
    id: "global-shortcuts",
    title: tr("shortcutHelp.global"),
    shortcuts: [
      ["Ctrl + /", tr("shortcutHelp.openCloseThisList")],
      ["Ctrl + O", tr("repoTabBar.openRepositoryFolderOrFile")],
      [tr("shortcutHelp.ctrlWheel"), tr("shortcutHelp.zoomTheEntireScreenImagesAnd")],
      ["Ctrl + ＋ / −", tr("shortcutHelp.zoomTheWholeScreenInOut")],
      ["Ctrl + 0", tr("shortcutHelp.resetUiZoomTo100")],
      ["Ctrl + P", tr("shortcutHelp.searchByFilename")],
      ["Ctrl + Shift + F", tr("shortcutHelp.searchFileContents")],
      ["Ctrl + F", tr("shortcutHelp.searchCommitsInHistoryOrFocus")],
      ["F5 / Ctrl + R", tr("shortcutHelp.refreshView")],
      ["Ctrl + PageUp / PageDown", tr("shortcutHelp.moveToPreviousNextTab")],
      ["Alt + [ / ]", tr("shortcutHelp.moveToPreviousNextTab")],
      ["Ctrl + 1 / 2 / 3 / 4", tr("shortcutHelp.openChangesHistoryFilesTerminal")],
      [tr("shortcutHelp.ctrlShiftArrow"), tr("shortcutHelp.moveFocusToTheAdjacentWorkspace")],
      ["↑ / ↓", tr("shortcutHelp.moveSelectionInFilesOrHistory")],
      ["← / →", tr("shortcutHelp.expandCollapseTheTreeMoveBetween")],
    ],
  },
  {
    id: "modal-shortcuts",
    title: tr("shortcutHelp.modal"),
    shortcuts: [
      ["Alt + M", tr("shortcutHelp.zoomTheSelectedFileOrDiff")],
      ["Ctrl + Z", tr("shortcutHelp.showActionsThatCanBeUndone")],
      ["Ctrl + S", tr("shortcutHelp.saveInTheTextEditingModal")],
    ],
  },
  {
    id: "console-shortcuts",
    title: "Console",
    shortcuts: [
      ["Ctrl + @", tr("shortcutHelp.toggleConsoleCtrlShift2On")],
      ["Alt + M", tr("shortcutHelp.zoomTheFocusedDrawer")],
      ["Shift + Enter", tr("shortcutHelp.newLineInConsole")],
      ["Ctrl + V", tr("shortcutHelp.pasteTextOrImagesIntoThe")],
      [tr("shortcutHelp.ctrlWheel"), tr("shortcutHelp.zoomConsoleText")],
    ],
  },
] as const;

export function ShortcutHelp() {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      const dialog = ref.current;
      if (!dialog || useAppStore.getState().branchSwitching || e.isComposing) return;
      const toggle = (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key === "/";
      if (!toggle && !(dialog.open && e.key === "Escape")) {
        if (dialog.open) {
          if (e.key === "F5" || ((e.ctrlKey || e.metaKey) && ["r", "p"].includes(e.key.toLowerCase()))) {
            e.preventDefault();
          }
          e.stopImmediatePropagation();
        }
        return;
      }
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.repeat) return;
      if (dialog.open) dialog.close();
      else dialog.showModal();
    };
    window.addEventListener("keydown", handleKey, true);
    return () => window.removeEventListener("keydown", handleKey, true);
  }, []);
  return (
    <dialog ref={ref} aria-labelledby="shortcut-heading"
      className="m-auto max-h-[90vh] max-w-[95vw] rounded-lg bg-base-100 p-5 text-base-content shadow-xl backdrop:bg-black/50">
      <header className="mb-3 flex items-center justify-between gap-5">
        <h2 id="shortcut-heading" className="font-semibold">{tr("shortcutHelp.keyboardShortcuts")}</h2>
        <button type="button" aria-label={tr("browseSpreadsheetView.close")} className="btn btn-ghost btn-xs"
          onClick={() => ref.current?.close()}>✕</button>
      </header>
      <div className="grid gap-3 text-sm sm:grid-cols-3">
        {shortcutGroups.map((group) => (
          <section key={group.id} aria-labelledby={group.id}
            className="rounded-lg border border-base-300 bg-base-200/40 p-3">
            <h3 id={group.id} className="mb-2 font-semibold">{group.title}</h3>
            <dl className="grid grid-cols-[auto_1fr] items-baseline gap-x-3 gap-y-2">
              {group.shortcuts.map(([keys, action]) => (
                <div className="contents" key={keys}><dt><kbd>{keys}</kbd></dt><dd>{action}</dd></div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </dialog>
  );
}
