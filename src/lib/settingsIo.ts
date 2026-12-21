import { tr } from "./i18n";
// New storage keys stay local until reviewed. Layout keys are namespaced by the panel library.
const PREFIX = "gitgui.";
const PANELS = "react-resizable-panels:";
const preferences = new Set([
  "theme", "editorTheme", "customThemes", "uiScale", "language", "editorSettings",
  "repoTabsPosition", "restoreTabsOnStartup", "titleBarShortcuts", "stagingOrder",
  "staging.stagedListMode", "staging.unstagedListMode", "staging.conflictedListMode",
  "terminalDrawerHeight", "terminalFontSize", "terminalPresentation", "terminalShell",
  "termLevel", "termCustom", "termCustomBase", "graphScale", "graphGutterWidthPx",
  "commitColumnWidthsPx", "commitColumnVisibility", "commitColumnOrder", "commitInfoFields",
  "diffContentMode", "cellDetailLayout", "cellDetailShowWhitespace", "hunkPanelCollapsed",
  "largeFileSoftWarningThresholdMiB", "macroLanguage", "browse.scope",
  "htmlPreview.anchorSync", "htmlPreview.scrollLink", "htmlPreview.spacer",
  "branchMenu.showMergeToOne", "branchMenu.showFanout",
].map(name => PREFIX + name));
const layouts = new Set([
  "main.v2", "center.v2", "shell.v1", "dock.v1", "detail.v1", "commitDetail.v1",
  "staging.v1", "browse.v1", "browseDock.v1", "quickOpen.v1", "searchInFiles.v1",
  "branchDiff.v1", "branchHistory.v1", "fileHistory.v1",
].map(name => PANELS + PREFIX + "layout." + name));

function allowed(key: string, includeLocalState: boolean) {
  return layouts.has(key) || (includeLocalState ? key.startsWith(PREFIX) : preferences.has(key));
}

export interface SettingsExport {
  version: 1;
  scope?: "preferences" | "local";
  exportedKeys: Record<string, string>;
}

/** The opt-in is deliberately not persisted across sessions. */
export function exportSettings(includeLocalState = false): string {
  const exportedKeys: Record<string, string> = {};
  if (typeof localStorage !== "undefined") {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key || !allowed(key, includeLocalState)) continue;
      const value = localStorage.getItem(key);
      if (value !== null) exportedKeys[key] = value;
    }
  }
  const data: SettingsExport = { version: 1, scope: includeLocalState ? "local" : "preferences", exportedKeys };
  return JSON.stringify(data, null, 2);
}

export interface ImportResult {
  /** 実際に localStorage に書き込んだキー数。 */
  applied: number;
  /** 失敗時のみセット。ユーザ向けの日本語メッセージ。 */
  error?: string;
}

function isExportShape(v: unknown): v is SettingsExport {
  if (typeof v !== "object" || v === null) return false;
  const obj = v as Record<string, unknown>;
  return obj.version === 1 &&
    (obj.scope === undefined || obj.scope === "preferences" || obj.scope === "local") &&
    typeof obj.exportedKeys === "object" && obj.exportedKeys !== null &&
    !Array.isArray(obj.exportedKeys);
}

/**
 * `exportSettings()` が出力した JSON を貼り付けて適用する。
 * - 壊れた JSON / 想定外の形は `error` を返すのみで何も書き込まない。
 * - scope のない旧バックアップは従来のローカル設定を復元する。
 */
export function importSettings(json: string): ImportResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return { applied: 0, error: tr("settingsIo.failedToParseJsonCheckThe") };
  }

  if (!isExportShape(parsed)) {
    return { applied: 0, error: tr("settingsIo.unexpectedSettingsFormat") };
  }

  if (typeof localStorage === "undefined") {
    return { applied: 0, error: tr("settingsIo.localstorageIsNotAvailableInThis") };
  }

  let applied = 0;
  for (const [key, value] of Object.entries(parsed.exportedKeys)) {
    if (!allowed(key, parsed.scope !== "preferences")) continue;
    if (typeof value !== "string") continue;
    localStorage.setItem(key, value);
    applied += 1;
  }
  return { applied };
}
