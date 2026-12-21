import { isWebBase } from "../../lib/remoteUrl";
import { LanguageSettings } from "./LanguageSettings";
import { tr } from "../../lib/i18n";
import { ViewerSettings } from "../plugins/ViewerSettings";
import { useEffect, useState, type ReactNode } from "react";
import { openWithAppName, pickOpenWithExecutable } from "./openWithActions";

import { useAppStore } from "../../store/app";
import {
  addOpenWithApp,
  getOpenWithApps,
  removeOpenWithApp,
  type OpenWithApp,
} from "../../lib/openWithApps";
import {
  addHostMapping,
  getHostMappings,
  removeHostMapping,
  type HostMapping,
} from "../../lib/hostMapping";
import {
  applyTheme,
  getStoredEditorTheme,
  getStoredTheme,
  setEditorTheme,
  EDITOR_THEMES,
  type EditorTheme,
  type ThemeName,
} from "./theme";
import { ThemePreviewList } from "./ThemePreviewList";
import { CustomThemeEditor } from "./CustomThemeEditor";
import { resetPanelLayout } from "./layout";
import {
  getStoredEditorSettings,
  persistEditorSettings,
  type EditorSettings,
  type TabSize,
} from "../../lib/editorSettings";
import { setEditorOptions } from "../../surfaces/MonacoDiffSurface";
import { getTerminalShellOptions } from "../../lib/terminalShell";
import { setStagingOrder, useStagingOrder } from "../../lib/stagingOrder";
import {
  MAX_LARGE_FILE_SOFT_WARNING_THRESHOLD_MIB,
  MIN_LARGE_FILE_SOFT_WARNING_THRESHOLD_MIB,
} from "../../lib/largeFilePrefs";
import { setGraphScale, useGraphScale } from "../../lib/graphScale";
import { GitSettingsTab } from "./GitSettingsTab";
import { SshSettingsTab } from "./SshSettingsTab";
import { exportSettings, importSettings } from "../../lib/settingsIo";
import { TERMS, type TermCustomBase, type TermLevel } from "../../lib/terms";
import { setTitleBarShortcut, useTitleBarShortcuts } from "../../lib/titleBarShortcuts";
import { AboutTab } from "./AboutTab";

const UI_SCALE_PRESETS = [
  { label: "85%", value: 0.85 },
  { label: "100%", value: 1 },
  { label: "125%", value: 1.25 },
  { label: "150%", value: 1.5 },
];

// グラフ（Tree）のレーン幅・ノード半径を掛ける係数のプリセット。行の高さには
// 効かせない（graphScale.ts 参照）。
const GRAPH_SCALE_PRESETS = [
  { label: tr("settingsModal.slim"), value: 0.75 },
  { label: tr("settingsModal.default"), value: 1 },
  { label: tr("settingsModal.spacious"), value: 1.25 },
];

const EDITOR_THEME_LABELS: Record<EditorTheme, string> = {
  "auto-vs": tr("settingsModal.vsAuto"),
  "auto-hc": tr("settingsModal.hcAuto"),
  "vs-dark": "vs-dark",
  vs: "vs (light)",
  "hc-black": "hc-black",
  "hc-light": "hc-light",
};

/** 設定行: ラベル(左) + コントロール(右)。 */
function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4 py-2">
      <span className="text-sm">{label}</span>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

/** 現在選択中のテーマだけを 1 行プレビュー表示する、折りたたみ時の代表行。 */
function CurrentThemeRow({ theme, onExpand }: { theme: ThemeName; onExpand: () => void }) {
  return (
    <button
      type="button"
      data-theme={theme}
      onClick={onExpand}
      title={tr("settingsModal.clickToShowTheThemeList")}
      className="flex w-full items-center gap-2 rounded-md border border-base-300 bg-base-100 px-3 py-2 text-left text-base-content hover:brightness-110"
    >
      <span className="w-4 shrink-0 text-center text-xs opacity-70">▸</span>
      <span className="flex-1 truncate text-sm font-medium capitalize">{theme}</span>
      <span className="flex shrink-0 gap-1">
        <span className="h-4 w-3 rounded-sm bg-primary" />
        <span className="h-4 w-3 rounded-sm bg-secondary" />
        <span className="h-4 w-3 rounded-sm bg-accent" />
        <span className="h-4 w-3 rounded-sm bg-neutral" />
      </span>
    </button>
  );
}

function AppearanceTab() {
  const uiScale = useAppStore((s) => s.uiScale);
  const setUiScale = useAppStore((s) => s.setUiScale);
  const [uiScalePreview, setUiScalePreview] = useState(uiScale);
  const repoTabsPosition = useAppStore((s) => s.repoTabsPosition);
  const setRepoTabsPosition = useAppStore((s) => s.setRepoTabsPosition);
  const stagingOrder = useStagingOrder();
  const graphScale = useGraphScale();
  const [theme, setTheme] = useState<ThemeName>(() => getStoredTheme());
  // テーマ一覧は既定で折りたたみ（現在のテーマ 1 行のみ表示）。36 テーマ分の
  // プレビューが常時展開だと他の設定（エディタテーマ/UIスケール/タブ配置等）まで
  // スクロールが届かなくなるため。
  const [themeListOpen, setThemeListOpen] = useState(false);

  useEffect(() => setUiScalePreview(uiScale), [uiScale]);

  const commitUiScale = () => {
    setUiScale(uiScalePreview);
  };

  return (
    <div className="flex flex-col divide-y divide-base-300">
      <div className="py-2">
        <button
          type="button"
          className="mb-1.5 flex w-full items-center justify-between gap-2 text-sm"
          onClick={() => setThemeListOpen((o) => !o)}
          aria-expanded={themeListOpen}
        >
          <span>{tr("settingsModal.themeEntireApp")}</span>
          <span className="flex items-center gap-1 text-xs opacity-60">
            {themeListOpen ? tr("browseSpreadsheetView.close") : tr("settingsModal.showList")}
            <span aria-hidden="true">{themeListOpen ? "▲" : "▼"}</span>
          </span>
        </button>
        {themeListOpen ? (
          <ThemePreviewList
            value={theme}
            onChange={(next) => {
              setTheme(next);
              applyTheme(next);
            }}
          />
        ) : (
          <CurrentThemeRow theme={theme} onExpand={() => setThemeListOpen(true)} />
        )}
      </div>

      {/* カスタムテーマの追加・編集（実行時に <style> を注入して増やす）。 */}
      <div className="flex flex-col gap-2 rounded-md border border-base-300 p-2">
        <CustomThemeEditor currentTheme={theme} onThemeChange={(next) => setTheme(next)} />
      </div>

      <Field label={tr("settingsModal.uiScale")}>
        <div className="flex flex-col items-end gap-2">
          <output className="text-sm tabular-nums" aria-live="polite">
            {Math.round(uiScalePreview * 100)}%
          </output>
          <input
            type="range"
            className="range range-sm w-56"
            min={0.5}
            max={3}
            step={0.05}
            value={uiScalePreview}
            aria-label={tr("settingsModal.uiScale")}
            onChange={(e) => setUiScalePreview(Number.parseFloat(e.target.value))}
            onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
            onPointerUp={commitUiScale}
            onPointerCancel={commitUiScale}
            onKeyUp={commitUiScale}
            onBlur={commitUiScale}
          />
          <div className="join">
            {UI_SCALE_PRESETS.map((p) => (
              <button
                key={p.value}
                type="button"
                className={`join-item btn btn-xs ${Math.abs(uiScalePreview - p.value) < 0.001 ? "btn-primary" : "btn-outline"}`}
                onClick={() => {
                  setUiScalePreview(p.value);
                  setUiScale(p.value);
                }}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>
      </Field>

      <Field label={tr("settingsModal.repositoryTabPlacement")}>
        {/* 「左」の選択肢を視覚的にも左側に置き、矢印アイコンで方向を明示する
            （以前は 上/左 の順で並んでいて「左」なのに右側にあるのが紛らわしかった）。 */}
        <div className="join">
          <button
            type="button"
            className={`join-item btn btn-sm gap-1.5 ${repoTabsPosition === "left" ? "btn-primary" : "btn-outline"}`}
            onClick={() => setRepoTabsPosition("left")}
            title={tr("settingsModal.useVerticalTabsOnTheLeft")}
          >
            <span aria-hidden="true">⬅</span>{tr("settingsModal.left")}
          </button>
          <button
            type="button"
            className={`join-item btn btn-sm gap-1.5 ${repoTabsPosition === "top" ? "btn-primary" : "btn-outline"}`}
            onClick={() => setRepoTabsPosition("top")}
          >
            <span aria-hidden="true">⬆</span>{tr("settingsModal.top")}
          </button>
        </div>
      </Field>

      <Field label={tr("settingsModal.stagingOrder")}>
        {/* SourceTree 派（Unstaged が上）と Fork 派（Staged が上）、好みで切り替え。 */}
        <div className="join">
          <button
            type="button"
            className={`join-item btn btn-sm ${stagingOrder === "unstagedFirst" ? "btn-primary" : "btn-outline"}`}
            onClick={() => setStagingOrder("unstagedFirst")}
          >
            {tr("settingsModal.unstagedOnTop")}
          </button>
          <button
            type="button"
            className={`join-item btn btn-sm ${stagingOrder === "stagedFirst" ? "btn-primary" : "btn-outline"}`}
            onClick={() => setStagingOrder("stagedFirst")}
          >
            {tr("settingsModal.stagedFirst")}
          </button>
        </div>
      </Field>

      <Field label={tr("settingsModal.graphAppearance")}>
        {/* レーン幅・ノードの大きさだけを縮小/拡大する（行の高さは可読性のため
            据え置き）。好みでスリムにしたい人向けのオプション。 */}
        <div className="join">
          {GRAPH_SCALE_PRESETS.map((p) => (
            <button
              key={p.value}
              type="button"
              className={`join-item btn btn-sm ${
                Math.abs(graphScale - p.value) < 0.01 ? "btn-primary" : "btn-outline"
              }`}
              onClick={() => setGraphScale(p.value)}
            >
              {p.label}
            </button>
          ))}
        </div>
      </Field>

      <Field label={tr("settingsModal.panelLayout")}>
        <button
          type="button"
          className="btn btn-sm btn-outline"
          title={tr("settingsModal.resetPanelSplitSizesToDefaults")}
          onClick={resetPanelLayout}
        >
          {tr("settingsModal.resetLayout")}
        </button>
      </Field>
    </div>
  );
}

const TERM_LEVEL_OPTIONS: { value: TermLevel; label: string }[] = [
  { value: "plain", label: tr("settingsModal.gentle") },
  { value: "git", label: tr("settingsModal.gitTerminology") },
  { value: "custom", label: tr("settingsModal.custom") },
];

const TERM_CUSTOM_BASE_OPTIONS: { value: TermCustomBase; label: string }[] = [
  { value: "plain", label: tr("settingsModal.gentle") },
  { value: "git", label: tr("settingsModal.gitTerminology") },
];

function TerminologyTab() {
  const termLevel = useAppStore((s) => s.termLevel);
  const setTermLevel = useAppStore((s) => s.setTermLevel);
  const termCustomBase = useAppStore((s) => s.termCustomBase);
  const setTermCustomBase = useAppStore((s) => s.setTermCustomBase);
  const termCustom = useAppStore((s) => s.termCustom);
  const setTermCustomOverride = useAppStore((s) => s.setTermCustomOverride);

  return (
    <div className="py-2">
      <LanguageSettings />

      <div className="mb-1.5 mt-2 flex items-center justify-between gap-4">
        <span className="text-sm">{tr("settingsModal.terminologySettings")}</span>
        <div role="tablist" className="tabs tabs-box w-fit">
          {TERM_LEVEL_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              type="button"
              role="tab"
              className={`tab tab-sm ${termLevel === opt.value ? "tab-active" : ""}`}
              onClick={() => setTermLevel(opt.value)}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {termLevel === "custom" && (
        <Field label={tr("settingsModal.customDefault")}>
          <select
            className="select select-sm select-bordered w-36"
            value={termCustomBase}
            onChange={(e) => setTermCustomBase(e.target.value as TermCustomBase)}
          >
            {TERM_CUSTOM_BASE_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </Field>
      )}

      <div className="mt-2 max-h-64 overflow-y-auto rounded-md border border-base-300">
        <table className="table table-xs">
          <thead className="sticky top-0 z-10 bg-base-200">
            <tr>
              <th>{tr("settingsModal.termDescription")}</th>
              <th>{tr("settingsModal.gentle")}</th>
              <th>{tr("settingsModal.gitTerminology")}</th>
              <th>{tr("settingsModal.customInput")}</th>
            </tr>
          </thead>
          <tbody>
            {TERMS.map((term) => (
              <tr key={term.id}>
                <td className="max-w-48">
                  <div className="font-mono text-xs">{term.id}</div>
                  {term.description && (
                    <div className="whitespace-normal text-[0.7rem] leading-tight opacity-60">
                      {term.description}
                    </div>
                  )}
                </td>
                <td className="whitespace-normal text-xs opacity-70">{term.plain}</td>
                <td className="whitespace-normal text-xs opacity-70">{term.git}</td>
                <td>
                  <input
                    type="text"
                    className="input input-xs input-bordered w-32"
                    placeholder={termCustomBase === "git" ? term.git : term.plain}
                    value={termCustom[term.id] ?? ""}
                    onChange={(e) => setTermCustomOverride(term.id, e.target.value)}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/**
 * 機能（動作）タブ。外観ではなくアプリの挙動に関わるトグル類をまとめる。
 * - 起動時に前回のリポジトリタブを復元
 * - ブランチ右クリックメニューの追加表示（BranchMenuSection）
 */
/** Windows かどうかの簡易判定（ファイル選択の補助表示にも使用）。 */
const IS_WINDOWS = /win/i.test(
  (typeof navigator !== "undefined" && (navigator.platform || navigator.userAgent)) || "",
);

/** シェル選択肢（プラットフォーム別）。 */
const SHELL_OPTIONS = getTerminalShellOptions();

function FunctionTab() {
  const restoreTabsOnStartup = useAppStore((s) => s.restoreTabsOnStartup);
  const setRestoreTabsOnStartup = useAppStore((s) => s.setRestoreTabsOnStartup);
  const terminalShell = useAppStore((s) => s.terminalShell);
  const setTerminalShell = useAppStore((s) => s.setTerminalShell);
  const terminalPresentation = useAppStore((s) => s.terminalPresentation);
  const setTerminalPresentation = useAppStore((s) => s.setTerminalPresentation);
  const largeFileThreshold = useAppStore((s) => s.largeFileSoftWarningThresholdMiB);
  const setLargeFileThreshold = useAppStore((s) => s.setLargeFileSoftWarningThresholdMiB);
  const [largeFileDraft, setLargeFileDraft] = useState(String(largeFileThreshold));

  useEffect(() => setLargeFileDraft(String(largeFileThreshold)), [largeFileThreshold]);

  const commitLargeFileThreshold = () => {
    const value = Number(largeFileDraft);
    setLargeFileThreshold(value);
  };

  return (
    <div className="flex flex-col divide-y divide-base-300">
      <Field label={tr("settingsModal.restoreThePreviousRepositoryTabsAt")}>
        <input
          type="checkbox"
          className="toggle toggle-sm"
          checked={restoreTabsOnStartup}
          onChange={(e) => setRestoreTabsOnStartup(e.target.checked)}
        />
      </Field>

      <Field label={tr("settingsModal.terminalShell")}>
        <select
          className="select select-sm select-bordered"
          value={terminalShell}
          onChange={(e) => setTerminalShell(e.target.value)}
        >
          {SHELL_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </Field>

      <Field label={tr("settingsModal.terminalDisplay")}>
        <div className="join">
          <button type="button" className={`join-item btn btn-sm ${terminalPresentation === "drawer" ? "btn-primary" : "btn-outline"}`} onClick={() => setTerminalPresentation("drawer")}>
            {tr("settingsModal.bottomDrawer")}
          </button>
          <button type="button" className={`join-item btn btn-sm ${terminalPresentation === "page" ? "btn-primary" : "btn-outline"}`} onClick={() => setTerminalPresentation("page")}>
            {tr("settingsModal.dedicatedPage")}
          </button>
        </div>
      </Field>

      <div className="flex items-center justify-between gap-4 py-2">
        <div>
          <div className="text-sm">{tr("settingsModal.confirmBeforeOpeningLargeFiles")}</div>
          <div className="mt-0.5 max-w-md text-[0.7rem] opacity-60">
            {tr("settingsModal.valuesCheckedBeforePassingToThe")}
          </div>
        </div>
        <label className="flex shrink-0 items-center gap-1 text-sm">
          <input
            type="number"
            min={MIN_LARGE_FILE_SOFT_WARNING_THRESHOLD_MIB}
            max={MAX_LARGE_FILE_SOFT_WARNING_THRESHOLD_MIB}
            step={10}
            className="input input-sm input-bordered w-24 text-right"
            value={largeFileDraft}
            onChange={(event) => setLargeFileDraft(event.target.value)}
            onBlur={commitLargeFileThreshold}
            onKeyDown={(event) => {
              if (event.key === "Enter") event.currentTarget.blur();
            }}
          />
          MiB
        </label>
      </div>

      <BranchMenuSection />
    </div>
  );
}

/** タイトルバーに常設するショートカットを選ぶ専用カテゴリ。 */
function TitleBarTab() {
  const shortcuts = useTitleBarShortcuts();
  const update = (key: keyof typeof shortcuts, enabled: boolean) => {
    setTitleBarShortcut(key, enabled);
  };

  return (
    <div className="flex flex-col divide-y divide-base-300">
      <div className="py-2 text-xs opacity-60">
        {tr("settingsModal.chooseWhichActionsAppearOnThe")}
      </div>
      <Field label={tr("settingsModal.fileSearchCtrlP")}>
        <input
          type="checkbox"
          className="toggle toggle-sm"
          checked={shortcuts.fileSearch}
          onChange={(event) => update("fileSearch", event.target.checked)}
        />
      </Field>
      <Field label={tr("settingsModal.fullTextSearchCtrlShiftF")}>
        <input
          type="checkbox"
          className="toggle toggle-sm"
          checked={shortcuts.fullTextSearch}
          onChange={(event) => update("fullTextSearch", event.target.checked)}
        />
      </Field>
      <Field label={tr("settingsModal.compareBranches")}>
        <input
          type="checkbox"
          className="toggle toggle-sm"
          checked={shortcuts.branchDiff}
          onChange={(event) => update("branchDiff", event.target.checked)}
        />
      </Field>
      <Field label={tr("settingsModal.terminalCtrl")}>
        <input
          type="checkbox"
          className="toggle toggle-sm"
          checked={shortcuts.terminal}
          onChange={(event) => update("terminal", event.target.checked)}
        />
      </Field>
    </div>
  );
}

/**
 * ブランチ右クリックメニューの「追加表示」設定。
 * 既定ではどちらも OFF（右クリックは単一ブランチ操作だけの軽い状態）。ON にすると
 * 一括系マージの近道を右クリックにも出す（本体は「ブランチ操作」サーフェス）。
 */
function BranchMenuSection() {
  const showMergeToOne = useAppStore((s) => s.branchMenuShowMergeToOne);
  const setShowMergeToOne = useAppStore((s) => s.setBranchMenuShowMergeToOne);
  const showFanout = useAppStore((s) => s.branchMenuShowFanout);
  const setShowFanout = useAppStore((s) => s.setBranchMenuShowFanout);

  return (
    <div className="py-2">
      <div className="mb-1 text-sm font-medium">{tr("settingsModal.branchContextMenuAdditionalDisplay")}</div>
      <Field label={tr("settingsModal.mergeIntoSelectedBranch")}>
        <input
          type="checkbox"
          className="toggle toggle-sm"
          checked={showMergeToOne}
          onChange={(e) => setShowMergeToOne(e.target.checked)}
        />
      </Field>
      <Field label={tr("gitActivity.mergeIntoMultipleBranches")}>
        <input
          type="checkbox"
          className="toggle toggle-sm"
          checked={showFanout}
          onChange={(e) => setShowFanout(e.target.checked)}
        />
      </Field>
    </div>
  );
}

const TAB_SIZE_OPTIONS: TabSize[] = [2, 4, 8];

/**
 * エディタ (Monaco) 専用の設定タブ。
 *
 * WebView 全体の倍率とは別に、Monaco の基準フォントサイズを指定する。
 * 変更は lib/editorSettings.ts で永続化しつつ、
 * MonacoDiffSurface.setEditorOptions() 経由で開いている全エディタに即反映する。
 */
function EditorTab() {
  const [settings, setSettings] = useState<EditorSettings>(() => getStoredEditorSettings());
  const [editorTheme, setEditorThemeState] = useState<EditorTheme>(() => getStoredEditorTheme());

  function update(patch: Partial<EditorSettings>) {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      persistEditorSettings(next);
      setEditorOptions(patch);
      return next;
    });
  }

  return (
    <div className="flex flex-col divide-y divide-base-300">
      <Field label={tr("settingsModal.editorMonacoTheme")}>
        <select
          className="select select-sm select-bordered w-56"
          value={editorTheme}
          onChange={(e) => {
            const next = e.target.value as EditorTheme;
            setEditorThemeState(next);
            setEditorTheme(next);
          }}
        >
          {EDITOR_THEMES.map((t) => (
            <option key={t} value={t}>
              {EDITOR_THEME_LABELS[t]}
            </option>
          ))}
        </select>
      </Field>

      <Field label={tr("settingsModal.fontSize")}>
        <input
          type="number"
          min={8}
          max={32}
          step={1}
          className="input input-sm input-bordered w-20"
          value={settings.fontSize}
          onChange={(e) => {
            const n = Number.parseInt(e.target.value, 10);
            if (Number.isFinite(n)) update({ fontSize: n });
          }}
        />
      </Field>

      <Field label={tr("settingsModal.wordWrap")}>
        <input
          type="checkbox"
          className="toggle toggle-sm"
          checked={settings.wordWrap === "on"}
          onChange={(e) => update({ wordWrap: e.target.checked ? "on" : "off" })}
        />
      </Field>

      <Field label={tr("settingsModal.minimap")}>
        <input
          type="checkbox"
          className="toggle toggle-sm"
          checked={settings.minimap}
          onChange={(e) => update({ minimap: e.target.checked })}
        />
      </Field>

      <Field label={tr("settingsModal.tabWidth")}>
        <select
          className="select select-sm select-bordered w-24"
          value={settings.tabSize}
          onChange={(e) => update({ tabSize: Number.parseInt(e.target.value, 10) as TabSize })}
        >
          {TAB_SIZE_OPTIONS.map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
      </Field>
    </div>
  );
}

/**
 * 設定のエクスポート/インポート（バックアップ）タブ。
 * localStorage の `gitgui.*` キーを JSON としてコピペできるようにする。
 * ほとんどの設定は起動時に読み込まれるだけなので、インポート後は再読み込みを促す。
 */
function BackupTab() {
  const [includeLocalState, setIncludeLocalState] = useState(false);
  const [exportText, setExportText] = useState(() => exportSettings());
  const [copyState, setCopyState] = useState<"idle" | "done" | "error">("idle");
  const [importText, setImportText] = useState("");
  const [importResult, setImportResult] = useState<{ ok: boolean; message: string } | null>(null);

  const refreshExport = () => {
    setExportText(exportSettings(includeLocalState));
    setCopyState("idle");
  };

  const copyExport = async () => {
    try {
      await navigator.clipboard.writeText(exportText);
      setCopyState("done");
    } catch {
      setCopyState("error");
    }
  };

  const applyImport = () => {
    const text = importText.trim();
    if (text.length === 0) {
      setImportResult({ ok: false, message: tr("settingsModal.thePasteFieldIsEmpty") });
      return;
    }
    const result = importSettings(text);
    if (result.error) {
      setImportResult({ ok: false, message: result.error });
      return;
    }
    setImportResult({
      ok: true,
      message: tr("settingsModal.appliedSettingsReloadToApplyThem", result.applied),
    });
  };

  return (
    <div className="flex flex-col gap-4">
      <div>
        <div className="mb-1 flex items-center justify-between">
          <span className="text-sm font-medium">{tr("settingsModal.export")}</span>
          <div className="flex items-center gap-2">
            {copyState === "done" ? (
              <span className="text-xs text-success">{tr("previousCrashNotice.copied")}</span>
            ) : null}
            {copyState === "error" ? (
              <span className="text-xs text-error">{tr("settingsModal.copyFailed")}</span>
            ) : null}
            <button type="button" className="btn btn-xs btn-outline" onClick={refreshExport}>
              {tr("settingsModal.regenerate")}
            </button>
            <button type="button" className="btn btn-xs btn-primary" onClick={() => void copyExport()}>
              {tr("fileStatusIcon.copy")}
            </button>
          </div>
        </div>
        <label className="mb-1 flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            className="checkbox checkbox-sm"
            checked={includeLocalState}
            onChange={(event) => {
              const enabled = event.currentTarget.checked;
              setIncludeLocalState(enabled);
              setExportText(exportSettings(enabled));
              setCopyState("idle");
            }}
          />
          {tr("settingsModal.includeLocalState")}
        </label>
        <p className={includeLocalState ? "mb-2 text-xs text-warning" : "mb-2 text-xs opacity-70"}>
          {tr(includeLocalState ? "settingsModal.localStateWarning" : "settingsModal.currentAppSettingsGitguiKeysIn")}
        </p>
        <textarea
          readOnly
          className="textarea textarea-bordered h-32 w-full font-mono text-xs"
          value={exportText}
          onFocus={(e) => e.currentTarget.select()}
        />
      </div>

      <div>
        <div className="mb-1 flex items-center justify-between">
          <span className="text-sm font-medium">{tr("settingsModal.import")}</span>
          <button type="button" className="btn btn-xs btn-primary" onClick={applyImport}>
            {tr("customThemeEditor.apply")}
          </button>
        </div>
        <textarea
          className="textarea textarea-bordered h-32 w-full font-mono text-xs"
          placeholder={tr("settingsModal.pasteExportedJsonHere")}
          value={importText}
          onChange={(e) => {
            setImportText(e.target.value);
            setImportResult(null);
          }}
        />
        {importResult ? (
          <div
            className={`mt-1 flex items-center justify-between gap-2 text-xs ${
              importResult.ok ? "text-success" : "text-error"
            }`}
          >
            <span>{importResult.message}</span>
            {importResult.ok ? (
              <button
                type="button"
                className="btn btn-xs btn-outline shrink-0"
                onClick={() => location.reload()}
              >
                {tr("commandLogModal.reload")}
              </button>
            ) : null}
          </div>
        ) : (
          <p className="mt-1 text-xs opacity-60">
            {tr("settingsModal.applyingThisOverwritesGitguiSettingsSome")}
          </p>
        )}
      </div>
    </div>
  );
}

/**
 * 「プログラムで開く」の登録アプリ管理タブ。ファイル行の右クリック「プログラムで開く」に
 * 並べるアプリ（表示名 + 実行ファイルの絶対パス）を追加/削除する。永続化は
 * lib/openWithApps.ts（localStorage）。実行ファイルの選択には OS のファイルダイアログを使う
 * （手入力も可）。ここでの登録は右クリックメニューへ即反映される（メニューは開くたびに
 * 一覧を読み直す）。
 */
function OpenWithTab() {
  const [apps, setApps] = useState<OpenWithApp[]>(() => getOpenWithApps());
  const [name, setName] = useState("");
  const [path, setPath] = useState("");

  const canAdd = name.trim().length > 0 && path.trim().length > 0;

  const pickExe = async () => {
    const selected = await pickOpenWithExecutable();
    if (!selected) return;
    setPath(selected);
    if (name.trim().length === 0) setName(openWithAppName(selected));
  };

  const add = () => {
    if (!canAdd) return;
    setApps(addOpenWithApp(name, path));
    setName("");
    setPath("");
  };

  const remove = (p: string) => {
    setApps(removeOpenWithApp(p));
  };

  return (
    <div className="flex flex-col gap-3 py-2">
      <p className="text-xs opacity-60">
        {tr("settingsModal.addAppsToOpenWithIn")}
      </p>

      <div className="rounded-md border border-base-300 p-3">
        <div className="mb-2 text-sm font-medium">{tr("settingsModal.addApp")}</div>
        <div className="flex flex-col gap-2">
          <label className="flex items-center gap-2">
            <span className="w-16 shrink-0 text-xs opacity-70">{tr("settingsModal.displayName")}</span>
            <input
              type="text"
              className="input input-sm input-bordered flex-1"
              placeholder={tr("settingsModal.eGNotepad")}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label className="flex items-center gap-2">
            <span className="w-16 shrink-0 text-xs opacity-70">{tr("settingsModal.path")}</span>
            <input
              type="text"
              className="input input-sm input-bordered flex-1 font-mono text-xs"
              placeholder={IS_WINDOWS ? "C:\\Windows\\notepad.exe" : "/usr/bin/…"}
              value={path}
              onChange={(e) => setPath(e.target.value)}
            />
            <button type="button" className="btn btn-sm btn-outline shrink-0" onClick={() => void pickExe()}>
              {tr("settingsModal.browse")}
            </button>
          </label>
          <div className="flex justify-end">
            <button type="button" className="btn btn-sm btn-primary" disabled={!canAdd} onClick={add}>
              {tr("gitErrorBanner.add")}
            </button>
          </div>
        </div>
      </div>

      <div>
        <div className="mb-1 text-sm font-medium">{tr("settingsModal.registeredApps")}</div>
        {apps.length === 0 ? (
          <p className="rounded-md border border-dashed border-base-300 px-3 py-4 text-center text-xs opacity-60">
            {tr("settingsModal.nothingHasBeenRegisteredYet")}
          </p>
        ) : (
          <ul className="divide-y divide-base-300 rounded-md border border-base-300">
            {apps.map((app) => (
              <li key={app.path} className="flex items-center gap-2 px-3 py-2">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm">{app.name}</div>
                  <div className="truncate font-mono text-[0.7rem] opacity-60" title={app.path}>
                    {app.path}
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-xs btn-ghost text-error shrink-0"
                  onClick={() => remove(app.path)}
                >
                  {tr("customThemeEditor.delete")}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

/**
 * 「ブラウザ / ホスト」タブ。タブ右クリックの「ブラウザで開く」が使う、remote ホスト →
 * web ベース URL の対応表を管理する。社内 Git サーバのように ssh の host が素直に https の
 * web URL へ対応しない環境で、ここに「このホストの web はここ」を登録しておくと
 * 「ブラウザで開く」がそのまま通る。クローン成功時の到達性プローブでも自動登録される
 * （その結果もここに現れる）。永続化は lib/hostMapping.ts（localStorage）。
 */
function HostMappingTab() {
  const [mappings, setMappings] = useState<HostMapping[]>(() => getHostMappings());
  const [host, setHost] = useState("");
  const [webBaseUrl, setWebBaseUrl] = useState("");

  const canAdd = host.trim().length > 0 && isWebBase(webBaseUrl.trim());

  const add = () => {
    if (!canAdd) return;
    setMappings(addHostMapping({ host, webBaseUrl }));
    setHost("");
    setWebBaseUrl("");
  };

  const remove = (h: string) => {
    setMappings(removeHostMapping(h));
  };

  return (
    <div className="flex flex-col gap-3 py-2">
      <p className="text-xs opacity-60">
        {tr("settingsModal.mappingOfRemoteHostWebPage")}
      </p>

      <div className="rounded-md border border-base-300 p-3">
        <div className="mb-2 text-sm font-medium">{tr("settingsModal.addMapping")}</div>
        <div className="flex flex-col gap-2">
          <label className="flex items-center gap-2">
            <span className="w-24 shrink-0 text-xs opacity-70">{tr("hostMappingDialog.host")}</span>
            <input
              type="text"
              className="input input-sm input-bordered flex-1 font-mono text-xs"
              placeholder={tr("settingsModal.exampleGitExampleCom")}
              value={host}
              onChange={(e) => setHost(e.target.value)}
            />
          </label>
          <label className="flex items-center gap-2">
            <span className="w-24 shrink-0 text-xs opacity-70">{tr("hostMappingDialog.webBasedUrl")}</span>
            <input
              type="text"
              className="input input-sm input-bordered flex-1 font-mono text-xs"
              placeholder={tr("settingsModal.eGHttpsGitExampleCom")}
              value={webBaseUrl}
              onChange={(e) => setWebBaseUrl(e.target.value)}
            />
          </label>
          <div className="flex justify-end">
            <button type="button" className="btn btn-sm btn-primary" disabled={!canAdd} onClick={add}>
              {tr("gitErrorBanner.add")}
            </button>
          </div>
        </div>
      </div>

      <div>
        <div className="mb-1 text-sm font-medium">{tr("settingsModal.registeredMappings")}</div>
        {mappings.length === 0 ? (
          <p className="rounded-md border border-dashed border-base-300 px-3 py-4 text-center text-xs opacity-60">
            {tr("settingsModal.nothingHasBeenRegisteredYet")}
          </p>
        ) : (
          <ul className="divide-y divide-base-300 rounded-md border border-base-300">
            {mappings.map((m) => (
              <li key={m.host} className="flex items-center gap-2 px-3 py-2">
                <div className="min-w-0 flex-1">
                  <div className="truncate font-mono text-sm" title={m.host}>
                    {m.host}
                  </div>
                  <div className="truncate font-mono text-[0.7rem] opacity-60" title={m.webBaseUrl}>
                    {m.webBaseUrl}
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-xs btn-ghost text-error shrink-0"
                  onClick={() => remove(m.host)}
                >
                  {tr("customThemeEditor.delete")}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

interface SettingsLeaf {
  id: string;
  label: string;
  disabled?: boolean;
  render: () => ReactNode;
}

interface SettingsTab {
  id: string;
  label: string;
  disabled?: boolean;
  render?: () => ReactNode;
  /** 左メニューにネスト表示するサブ項目（例: SSH → 鍵 / 接続先）。 */
  children?: SettingsLeaf[];
}

// 将来のタブ追加はこの配列に足すだけ。SSH のように children を持たせると、
// 左メニューにネストしたサブ項目として表示される。
const TABS: SettingsTab[] = [
  { id: "appearance", label: tr("settingsModal.appearance"), render: () => <AppearanceTab /> },
  { id: "titleBar", label: tr("settingsModal.titleBar"), render: () => <TitleBarTab /> },
  { id: "terminology", label: tr("settingsModal.languageTerms"), render: () => <TerminologyTab /> },
  { id: "function", label: tr("settingsModal.features"), render: () => <FunctionTab /> },
  { id: "viewerPlugins", label: tr("settingsModal.viewerPlugin"), render: () => <ViewerSettings /> },
  { id: "openWith", label: tr("browseExplorer.openWithProgram"), render: () => <OpenWithTab /> },
  { id: "hostMapping", label: tr("settingsModal.browserHosts"), render: () => <HostMappingTab /> },
  { id: "editor", label: tr("settingsModal.editor"), render: () => <EditorTab /> },
  { id: "git", label: "Git", render: () => <GitSettingsTab /> },
  { id: "backup", label: tr("settingsModal.backup"), render: () => <BackupTab /> },
  {
    id: "ssh",
    label: "SSH",
    children: [
      { id: "ssh:keys", label: tr("settingsModal.keys"), render: () => <SshSettingsTab section="keys" /> },
      { id: "ssh:hosts", label: tr("settingsModal.connection"), render: () => <SshSettingsTab section="hosts" /> },
    ],
  },
  { id: "about", label: tr("settingsModal.about"), render: () => <AboutTab /> },
];

/** 全タブを「描画可能なリーフ」の平坦なリストに展開する（children を持つ親は除く）。 */
const LEAF_TABS: SettingsLeaf[] = TABS.flatMap((tab) =>
  tab.children ? tab.children : tab.render ? [{ ...tab, render: tab.render }] : [],
);

/** ⚙ 設定モーダル。タブ制で拡張しやすい構成。「外観」「エディタ」「Git」「SSH」を実装済み。 */
export function SettingsModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [activeTab, setActiveTab] = useState(TABS[0].id);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  // activeTab は常にリーフ id（appearance / function / editor / git / ssh:keys / ssh:hosts）。
  // 親 "ssh" が選ばれた場合は既定で 鍵（ssh:keys）にフォールバックする。
  const current =
    LEAF_TABS.find((t) => t.id === activeTab) ??
    (activeTab === "ssh" ? LEAF_TABS.find((t) => t.id === "ssh:keys") : undefined) ??
    LEAF_TABS[0];

  return (
    <div className="modal modal-open top-8" role="dialog">
      <div className="modal-box flex h-[70vh] max-h-[70vh] w-[46rem] max-w-[92vw] flex-col overflow-hidden">
        <div className="mb-2 flex items-center justify-between">
          <h3 className="text-base font-semibold">{tr("settingsModal.settings")}</h3>
          <button
            type="button"
            className="btn btn-circle btn-xs btn-ghost"
            aria-label={tr("browseSpreadsheetView.close")}
            onClick={onClose}
          >
            ✕
          </button>
        </div>

        <div className="flex min-h-0 flex-1 flex-col gap-3 sm:flex-row">
          {/* 左: タブリスト（縦）。children を持つタブ（SSH）はサブ項目をネスト表示する。 */}
          <ul className="menu menu-sm flex-nowrap max-h-32 sm:max-h-full w-full shrink-0 overflow-y-auto rounded-md bg-base-200 p-1 sm:w-40">
            {TABS.map((tab) =>
              tab.children ? (
                <li key={tab.id}>
                  {/* 親（SSH）自体は選択で先頭サブ項目（鍵）へ。サブ項目が選択中なら強調。 */}
                  <button
                    type="button"
                    className={activeTab.startsWith(`${tab.id}:`) ? "menu-active" : ""}
                    onClick={() => setActiveTab(tab.children![0].id)}
                  >
                    {tab.label}
                  </button>
                  <ul>
                    {tab.children.map((child) => (
                      <li key={child.id}>
                        <button
                          type="button"
                          className={activeTab === child.id ? "menu-active" : ""}
                          onClick={() => setActiveTab(child.id)}
                        >
                          {child.label}
                        </button>
                      </li>
                    ))}
                  </ul>
                </li>
              ) : (
                <li key={tab.id}>
                  <button
                    type="button"
                    className={`${activeTab === tab.id ? "menu-active" : ""} ${
                      tab.disabled ? "pointer-events-none opacity-40" : ""
                    }`}
                    onClick={() => !tab.disabled && setActiveTab(tab.id)}
                  >
                    {tab.label}
                  </button>
                </li>
              ),
            )}
          </ul>

          {/* 右: タブ内容 */}
          <div className="min-w-0 flex-1 overflow-y-auto px-1">
            {current.render ? current.render() : (
              <p className="p-4 text-sm opacity-60">{tr("settingsModal.comingSoon")}</p>
            )}
          </div>
        </div>
      </div>
      <div className="modal-backdrop" onClick={onClose} />
    </div>
  );
}
