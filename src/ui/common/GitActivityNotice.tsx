import { tr } from "../../lib/i18n";
import { useSyncExternalStore } from "react";

import { getGitActivitySnapshot, subscribeGitActivity } from "../../services/gitActivity";
import { useAppStore } from "../../store/app";

/** Non-blocking notice for slow operations; quick reads never reach the screen. */
export function GitActivityNotice() {
  const activities = useSyncExternalStore(subscribeGitActivity, getGitActivitySnapshot);
  // Clone streams through a direct Tauri channel rather than WorkspaceService.
  const cloneRunning = useAppStore((state) => state.cloneRunning);
  if (activities.length === 0 && !cloneRunning) return null;
  const label = cloneRunning ? tr("gitActivity.clone") : activities[0].label;
  const count = activities.reduce((total, activity) => total + activity.count, 0) + (cloneRunning ? 1 : 0);
  return (
    <div className="git-activity-notice pointer-events-none fixed right-3 top-10 z-[1001] max-w-[min(90vw,24rem)] rounded border border-base-300 bg-base-200 px-3 py-2 text-xs shadow-lg" role="status" aria-live="polite">
      <span className="loading loading-spinner loading-xs mr-2 align-middle" aria-hidden="true" />
      {label}{tr("gitActivityNotice.label")}{count > 1 ? tr("gitActivityNotice.more", count - 1) : ""}
    </div>
  );
}
