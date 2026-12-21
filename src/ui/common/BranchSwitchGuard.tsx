import { tr } from "../../lib/i18n";
import { useEffect, type ReactNode } from "react";

/** Keep the active UI mounted, but prevent edits while Git changes the working tree. */
export function BranchSwitchGuard({ busy, children }: { busy: boolean; children: ReactNode }) {
  useEffect(() => {
    if (!busy) return;
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    const block = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    window.addEventListener("keydown", block, true);
    return () => window.removeEventListener("keydown", block, true);
  }, [busy]);

  return (
    <>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col" inert={busy ? true : undefined}>
        {children}
      </div>
      {busy && (
        <div className="fixed inset-x-0 bottom-0 top-8 z-[1002] flex flex-col items-center justify-center gap-3 bg-base-100/95 text-sm" role="status" aria-live="polite">
          <span className="loading loading-spinner loading-md text-primary" aria-hidden="true" />
          {tr("branchSwitchGuard.switchingBranches")}
        </div>
      )}
    </>
  );
}
