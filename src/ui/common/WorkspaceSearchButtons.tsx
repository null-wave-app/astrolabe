import { tr } from "../../lib/i18n";
import { useAppStore } from "../../store/app";

const toolbarActionClass =
  "flex h-full shrink-0 items-center gap-1 px-2.5 text-xs text-base-content/70 transition-colors hover:bg-base-content/10 hover:text-base-content";

/** ファイル名検索の共通入口。タイトルバーと Workspace サイドバーから再利用できる。 */
export function FileSearchButton({ compact = false }: { compact?: boolean }) {
  const setBrowseMode = useAppStore((s) => s.setBrowseMode);
  const setQuickOpenOpen = useAppStore((s) => s.setQuickOpenOpen);
  return (
    <button
      type="button"
      className={compact ? "btn btn-xs btn-square btn-ghost" : toolbarActionClass}
      title={tr("workspaceSearchButtons.searchByFilenameCtrlP")}
      aria-label={tr("shortcutHelp.searchByFilename")}
      onClick={() => {
        setBrowseMode(true);
        setQuickOpenOpen(true);
      }}
    >
      <svg
        xmlns="http://www.w3.org/2000/svg"
        className="h-3.5 w-3.5"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
        <path d="M14 2v6h6" />
        <circle cx="10" cy="14" r="2.5" />
        <path d="m12 16 2 2" />
      </svg>
      {!compact && <span>{tr("terms.files")}</span>}
    </button>
  );
}

/** ファイル内容検索の共通入口。タイトルバーと Workspace サイドバーから再利用できる。 */
export function FullTextSearchButton({ compact = false }: { compact?: boolean }) {
  const setSearchInFilesOpen = useAppStore((s) => s.setSearchInFilesOpen);
  return (
    <button
      type="button"
      className={compact ? "btn btn-xs btn-square btn-ghost" : toolbarActionClass}
      title={tr("workspaceSearchButtons.searchFileContentsCtrlShiftF")}
      aria-label={tr("workspaceSearchButtons.searchFileContents")}
      onClick={() => setSearchInFilesOpen(true)}
    >
      <svg
        xmlns="http://www.w3.org/2000/svg"
        className="h-3.5 w-3.5"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <circle cx="11" cy="11" r="7" />
        <path d="m20 20-4-4" />
        <path d="M8 9h6M8 12h4" />
      </svg>
      {!compact && <span>{tr("workspaceSearchButtons.fullTextSearch")}</span>}
    </button>
  );
}
