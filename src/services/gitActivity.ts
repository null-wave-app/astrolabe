import { tr } from "../lib/i18n";
/** User-visible operations only. Fast background reads finish before the display delay and do not
 * flash the notice. Do not include arguments: paths and remote URLs may contain sensitive data. */
const operationLabels: Record<string, string> = {
  openRepo: tr("gitActivity.loadingRepository"), clone: tr("gitActivity.clone"), init: tr("gitActivity.createRepository"),
  log: tr("gitActivity.loadingHistory"), status: tr("gitActivity.loadChanges"), branches: tr("gitActivity.loadBranches"),
  tags: tr("gitActivity.loadingTags"), stashes: tr("gitActivity.loadStashes"), listWorktrees: tr("gitActivity.loadWorktrees"),
  listFiles: tr("gitActivity.loadingFileList"), browseListDir: tr("gitActivity.loadFolder"),
  browseListFiles: tr("gitActivity.loadingFileList"), grep: tr("gitActivity.searchFiles"),
  diff: tr("gitActivity.loadingDiff"), diffFiles: tr("gitActivity.loadDiffList"), remergeDiffPaths: tr("gitActivity.loadMergeDiff"),
  fileSize: tr("gitActivity.checkingFileSize"), mergeBase: tr("gitActivity.checkMergeBase"), unpushedCommits: tr("gitActivity.checkUnpushedCommits"),
  fileContent: tr("gitActivity.loadingFile"), fileContentForceText: tr("gitActivity.loadingFile"), fileDataUrl: tr("gitActivity.loadingFile"),
  spreadsheetModel: tr("gitActivity.loadExcelFile"), spreadsheetPart: tr("gitActivity.loadExcelFile"),
  stage: tr("terms.staging"), stageAll: tr("gitActivity.stageAll"), unstage: tr("gitActivity.unstage"), unstageAll: tr("gitActivity.unstageAll"),
  stagedSize: tr("gitActivity.checkStagingSize"), stagedFileSizes: tr("gitActivity.checkingFileSize2"), conflictSides: tr("gitActivity.checkConflicts"),
  discard: tr("gitActivity.discardChanges"), deleteUntracked: tr("gitActivity.deleteUntrackedFiles"), cleanAll: tr("gitActivity.deleteUntrackedFiles"),
  applyPatch: tr("gitActivity.applyPatch"), restoreSource: tr("gitActivity.restoreFile"), commit: tr("terms.commit"),
  resolveOurs: tr("gitActivity.resolveConflicts"), resolveTheirs: tr("gitActivity.resolveConflicts"), recreateConflict: tr("gitActivity.restoreConflict"),
  createBranch: tr("gitActivity.createBranch"), renameBranch: tr("gitActivity.renameBranch"), deleteBranch: tr("gitActivity.deleteBranch"),
  switchBranch: tr("gitActivity.switchBranch"), fetch: "Fetch", pull: "Pull", push: "Push", pushBranches: tr("gitActivity.pushMultipleBranches"),
  merge: tr("gitActivity.merge"), updateBranch: tr("gitActivity.updateBranch"), fetchRemoteToLocal: tr("gitActivity.fetchBranch"),
  createWorktree: "Worktree", addWorktree: tr("gitActivity.createWorktree"), removeWorktree: tr("gitActivity.deleteWorktree"),
  resetTo: tr("gitActivity.reset"), revertCommit: "Revert", cherryPick: "Cherry-pick", checkoutCommit: tr("gitActivity.checkOutCommit"),
  createTag: tr("gitActivity.createTag"), deleteTag: tr("gitActivity.deleteTag"), mergePreview: tr("gitActivity.checkMerge"), fanoutMerge: tr("gitActivity.mergeIntoMultipleBranches"),
  stashCreate: tr("gitActivity.createStash"), stashApply: tr("gitActivity.applyStash"), stashPop: tr("gitActivity.restoreStash"),
  stashDrop: tr("gitActivity.deleteStash"), stashClear: tr("gitActivity.deleteStash"),
  commitCount: tr("gitActivity.countCommits"), getConfig: tr("gitActivity.loadGitSettings"), setConfig: tr("gitActivity.saveGitSettings"),
  configEntries: tr("gitActivity.loadGitSettings"), remotes: tr("gitActivity.checkRemotes"), addRemote: tr("gitActivity.addRemote"),
  removeRemote: tr("gitActivity.deleteRemote"), setRemoteUrl: tr("gitActivity.editRemote"), brokenDiffDrivers: tr("gitActivity.checkDiffSettings"),
  eolInfo: tr("gitActivity.checkLineEndings"), renormalize: tr("gitActivity.normalizeLineEndings"), mergeInProgress: tr("gitActivity.checkMergeStatus"),
  mergeAbort: tr("gitActivity.abortMerge"), removeIndexLock: tr("gitActivity.releaseGitLock"),
};

export interface GitActivity { label: string; count: number }
const listeners = new Set<() => void>();
let snapshot: GitActivity[] = [];
const counts = new Map<string, number>();
const DISPLAY_DELAY_MS = 500;

function publish() {
  snapshot = Array.from(counts, ([label, count]) => ({ label, count }));
  listeners.forEach((listener) => listener());
}

export function subscribeGitActivity(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function getGitActivitySnapshot(): GitActivity[] { return snapshot; }

function begin(label: string): () => void {
  let visible = false;
  const timer = setTimeout(() => {
    visible = true;
    counts.set(label, (counts.get(label) ?? 0) + 1);
    publish();
  }, DISPLAY_DELAY_MS);
  let ended = false;
  return () => {
    if (ended) return;
    ended = true;
    clearTimeout(timer);
    if (visible) {
      const remaining = (counts.get(label) ?? 1) - 1;
      if (remaining > 0) counts.set(label, remaining);
      else counts.delete(label);
      publish();
    }
  };
}

/** Track overlapping service calls independently without changing their results or errors. */
export function withGitActivity<T extends object>(
  service: T,
  worktreeSwitch?: { begin: () => void; finish: () => void },
): T {
  const wrappers = new Map<PropertyKey, unknown>();
  return new Proxy(service, {
    get(target, key, receiver) {
      const value = Reflect.get(target, key, receiver);
      const label = typeof key === "string" ? operationLabels[key] : undefined;
      if (!label || typeof value !== "function") return value;
      if (!wrappers.has(key)) {
        wrappers.set(key, (...args: unknown[]) => {
          const end = begin(label);
          const switchesWorktree = key === "switchBranch" || key === "checkoutCommit";
          if (switchesWorktree) worktreeSwitch?.begin();
          const finish = () => {
            end();
            if (switchesWorktree) worktreeSwitch?.finish();
          };
          try {
            return Promise.resolve(Reflect.apply(value, target, args)).finally(finish);
          } catch (error) {
            finish();
            throw error;
          }
        });
      }
      return wrappers.get(key);
    },
  });
}
