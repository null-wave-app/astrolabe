import { tr } from "./lib/i18n";
import { tabKind, tabPath, tabTerminal } from "./lib/workspaceTab";
import { activeTab } from "./lib/workspaceKind";
import { FolderSidebar } from "./ui/common/FolderSidebar";
import { BrowseViewer } from "./ui/browse/BrowseViewer";
import { useWorkspaceDrop } from "./ui/hooks/useWorkspaceDrop";
import { inspectPath } from "./ui/hooks/useOpenWorkspace";
import { useWorkspaceFocus } from "./ui/hooks/useWorkspaceFocus";
import { useTerminalHotkey } from "./ui/terminal/useTerminalHotkey";
import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useIsFetching, useQueryClient } from "@tanstack/react-query";
import { Group, Panel, Separator, useDefaultLayout } from "react-resizable-panels";

import { useAppStore } from "./store/app";
import { getRecentRepos, pushRecentRepo, removeRecentRepo } from "./store/recentRepos";
import { getRestoreTabsOnStartup, getSavedRepoTabs, hasSavedRepoTabs } from "./lib/repoTabsPersistence";
import { basename, samePath } from "./lib/path";
import { workspace } from "./services";
import { breadcrumb } from "./lib/breadcrumbs";
import { TitleBar } from "./ui/common/TitleBar";
import { ShortcutHelp } from "./ui/common/ShortcutHelp";
import { TopBar } from "./ui/common/TopBar";
import { RepoTabBar } from "./ui/common/RepoTabBar";
import { GitErrorBanner } from "./ui/common/GitErrorBanner";
import { GitActivityNotice } from "./ui/common/GitActivityNotice";
import { BranchSwitchGuard } from "./ui/common/BranchSwitchGuard";
import { BrokenDiffDriverNotice } from "./ui/common/BrokenDiffDriverNotice";
import { PreviousCrashNotice } from "./ui/common/PreviousCrashNotice";
import { ErrorBoundary } from "./ui/common/ErrorBoundary";
import { RefSidebar } from "./ui/sidebar/RefSidebar";
import { CommitGraphPanel } from "./ui/graph/CommitGraphPanel";
import { DetailPane } from "./ui/detail/DetailPane";
import { DiffModal } from "./ui/diff/DiffModal";
import { BranchDiffModal } from "./ui/diff/BranchDiffModal";
import { GraphModal } from "./ui/graph/GraphModal";
import { BranchHistoryModal } from "./ui/graph/BranchHistoryModal";
import { FanoutMergeDialog } from "./ui/sidebar/FanoutMergeDialog";
import { BranchOpsModal } from "./ui/sidebar/BranchOpsModal";
import { StagingModal } from "./ui/detail/StagingModal";
import { EditFileModal } from "./ui/detail/EditFileModal";
import { FileHistoryModal } from "./ui/detail/FileHistoryModal";
import { RepoSettingsModal } from "./ui/common/RepoSettingsModal";
import { BrowseView } from "./ui/browse/BrowseView";
import { TerminalDrawer } from "./ui/terminal/TerminalDrawer";
import { terminalWorkspaceFromRepoPath } from "./ui/terminal/terminalWorkspace";
import { QuickOpenPalette } from "./ui/browse/QuickOpenPalette";
import { SearchInFilesPalette } from "./ui/browse/SearchInFilesPalette";
import { useCurrentRepoQuery, invalidateRepoQueries } from "./ui/hooks/queries";
import { markStartup } from "./lib/startupTiming";
import { useRefreshOnAppFocus } from "./ui/hooks/useRefreshOnAppFocus";
import { LAYOUT_ID_CENTER, LAYOUT_ID_MAIN, LAYOUT_ID_SHELL } from "./ui/common/layout";

/**
 * 起動時の自動復元: バックエンドは single-active リポジトリをメモリにしか持たないため、
 * アプリを再読み込み/再起動するたびに毎回手動で開き直す必要があった。ここでは
 * currentRepo() が「本当に何も開いていない」(null) と確定した時にだけ、localStorage に
 * 保存された前回のタブ列（`getSavedRepoTabs()`）を復元する。
 *
 * 復元の中身:
 *   - 設定「起動時に前回のタブを復元」(getRestoreTabsOnStartup、既定 true) が OFF なら
 *     何もしない（タブを開かない）。
 *   - 保存タブ列がある場合は各パスの openRepo を順に試み（＝存在確認を兼ねる）、成功した
 *     ものだけを保存時の順序で `restoreRepoTabs` に渡す。もう存在しないリポジトリは
 *     スキップし、他のタブの復元は止めない（1 つの死んだパスで復元全体を壊さない）。
 *     アクティブタブは最後に開くことで、バックエンドの single-active 状態が復元後の
 *     アクティブと一致する。アクティブが死んでいれば最後に開けたタブをアクティブにする。
 *   - 保存タブが空（本機能導入前からのユーザー等）の時は従来どおり recentRepos[0] を
 *     開くフォールバックを残す。
 *
 * 二重オープン防止:
 *   - `attempted` ref で「このマウント中に一度試みたか」を記録（StrictMode の二重実行下でも
 *     ref はインスタンスに紐づくため安全）。
 *   - currentRepoQuery がローディング中は判定を保留（早合点で二重オープンしないため）。
 *   - repoPath が既に非 null（手動オープン後）なら何もしない。
 *
 * 失敗はすべて GitError バナーを出さずサイレントに握り潰す。
 */
function useAutoRestoreLastRepo(currentRepoData: { path: string } | null | undefined, isLoading: boolean) {
  const repoPath = useAppStore(activeTab);
  const setRepoPath = useAppStore((s) => s.setRepoPath);
  const restoreRepoTabs = useAppStore((s) => s.restoreRepoTabs);
  const qc = useQueryClient();
  const attempted = useRef(false);

  useEffect(() => {
    if (attempted.current) return;
    if (isLoading) return; // バックエンド問い合わせ確定までは判断しない
    attempted.current = true;

    if (!getRestoreTabsOnStartup()) return; // 設定 OFF: タブを開かない

    const saved = getSavedRepoTabs();

    // (A) バックエンドに既に active repo がある（tauri dev 再起動 / webview クラッシュ復帰で
    //     backend プロセスが生存しているケース）でも、保存タブ列を UI の正とする。
    //     保存列に無い active は、Open一覧から明示的に閉じた古いRepoがバックエンドに残った
    //     状態なので、ここで末尾へ暗黙追加しない。保存列に含まれる場合だけ復元する。
    if (currentRepoData && (!saved.activePath || tabKind(saved.activePath) === "repo")) {
      const active = currentRepoData.path;
      if (saved.paths.some((path) => samePath(path, active))) {
        restoreRepoTabs(saved.paths, active);
        invalidateRepoQueries(qc, active);
        return;
      }
      // 保存タブに無い backend active は stale とみなし、(B) の保存列復元へ進む。
    }

    // (B) active 無し（cold start）: repoPath も無いときだけ復元処理へ。
    if (repoPath !== null) return;

    if (saved.paths.length === 0) {
      // 保存キーが存在する空配列は、ユーザーが Open一覧を明示的に空にした状態。
      // 初回導入時（キー無し）だけ recentRepos の後方互換フォールバックを使う。
      if (hasSavedRepoTabs()) return;
      // 保存タブが無い（旧ユーザー等）: 従来どおり最後に開いたリポジトリだけ復元する。
      const lastRepo = getRecentRepos()[0];
      if (!lastRepo) return;
      if (tabKind(lastRepo) !== "repo") {
        void inspectPath(tabPath(lastRepo)).then(() => setRepoPath(lastRepo)).catch(() => removeRecentRepo(lastRepo));
        return;
      }
      workspace
        .openRepo(lastRepo)
        .then((repoInfo) => {
          setRepoPath(repoInfo.path);
          pushRecentRepo(repoInfo.path);
          invalidateRepoQueries(qc, repoInfo.path);
        })
        .catch(() => {
          // 開けなかった（フォルダ移動/削除など）: サイレントに諦め、最近リストから除去。
          removeRecentRepo(lastRepo);
        });
      return;
    }

    // Git の検証より先にタブを戻す。問題リポジトリが開けなくても一覧は失わない。
    const active = saved.activePath;
    restoreRepoTabs(saved.paths, null);
    const ordered = active ? [active, ...saved.paths.filter((p) => p !== active)] : saved.paths;

    void (async () => {
      // backend は single-active。active を優先し、失敗時だけ次候補へ進む。
      for (const p of ordered) {
        try {
          if (activeTab(useAppStore.getState())) return;
          if (tabKind(p) !== "repo") {
            const found = await inspectPath(tabPath(p));
            if ((found.kind === "file") !== (tabKind(p) === "file")) continue;
            if (!activeTab(useAppStore.getState())) restoreRepoTabs(saved.paths, p);
            return;
          }
          const info = await workspace.openRepo(p);
          if (activeTab(useAppStore.getState())) return;
          const finalTabs = saved.paths
            .map((savedPath) => (savedPath === p ? info.path : savedPath))
            .filter((path, index, paths) => paths.indexOf(path) === index);
          restoreRepoTabs(finalTabs, info.path);
          pushRecentRepo(info.path);
          invalidateRepoQueries(qc, info.path);
          return;
        } catch {
          // 他の保存タブは残したまま次候補を試す。
        }
      }
    })();
  }, [isLoading, currentRepoData, repoPath, setRepoPath, restoreRepoTabs, qc]);
}

// パネルサイズを localStorage に永続化するためのストレージ（Tauri/ブラウザ双方で存在）。
const layoutStorage = typeof localStorage !== "undefined" ? localStorage : undefined;

/** Let xterm own shortcuts while its surface has focus. Prevent browser-level reload/print defaults,
 * but do not stop propagation: xterm still receives the key and can send it to the shell. */
function allowGlobalShortcut(event: KeyboardEvent): boolean {
  if (useAppStore.getState().branchSwitching) {
    event.preventDefault();
    return false;
  }
  // The shortcut reference is a native modal. It is mounted below App, so its
  // capture listener is registered after these global listeners; guard here as
  // well so Ctrl+P/F5/etc. cannot act underneath the help dialog.
  if (document.querySelector('dialog[open][aria-labelledby="shortcut-heading"]')) {
    return false;
  }
  const target = event.target;
  if (!(target instanceof Element) || !target.closest(".xterm, .xterm-host")) return true;
  const key = event.key.toLowerCase();
  if (event.key === "F5" || ((event.ctrlKey || event.metaKey) && (key === "r" || key === "p"))) {
    event.preventDefault();
  }
  return false;
}

/**
 * ネイティブ（WebView）の既定コンテキストメニューを抑止する。ただし Monaco エディタ内と
 * input/textarea/contenteditable では native copy/paste を活かすため素通しする。
 * 独自メニュー（ファイル行・ブランチ行）は各行の onContextMenu 側で開く。
 */
function useSuppressNativeContextMenu() {
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      const el = e.target as HTMLElement | null;
      if (el?.closest(".monaco-editor, input, textarea, [contenteditable=''], [contenteditable='true']")) {
        return; // native メニューを許可
      }
      e.preventDefault();
    };
    document.addEventListener("contextmenu", handler);
    return () => document.removeEventListener("contextmenu", handler);
  }, []);
}

/**
 * 表示中のビュー（変更/履歴/閲覧）と開いているリポジトリの切り替えを監査ログに残す。
 * クラッシュ時に「どの画面で落ちたか」を後から追えるようにするための足跡。
 */
function useViewBreadcrumbs() {
  const centerView = useAppStore((s) => s.centerView);
  const browseMode = useAppStore((s) => s.browseMode);
  const repoPath = useAppStore((s) => s.repoPath);

  useEffect(() => {
    breadcrumb("view", browseMode ? "browse" : centerView);
  }, [centerView, browseMode]);

  useEffect(() => {
    if (repoPath) breadcrumb("repo", repoPath);
  }, [repoPath]);
}

/** リポジトリを選ぶ前でも、Git 未導入なら公式インストーラーへの導線を表示する。 */
function useGitInstallationGuide() {
  const setLastError = useAppStore((s) => s.setLastError);
  useEffect(() => {
    void invoke<boolean>("git_available")
      .then((available) => {
        if (!available) {
          setLastError({
            kind: "unknown",
            message: tr("app.gitNotFoundInstallGitFor"),
            actions: [{ id: "installGit", label: tr("app.getGitForWindows") }],
          });
        }
      })
      // Tauri 外の開発表示では command が存在しないため、案内を誤表示しない。
      .catch(() => undefined);
  }, [setLastError]);
}

/**
 * WebView のリロード抑止（アプリ全体のリロードガード）。Tauri の WebView では F5 と
 * Ctrl/Cmd+R がページ全体を再読み込みし、React の全状態（選択・開いているモーダル・
 * スクロール・タブ）を吹き飛ばす。ユーザーが本当に欲しいのは「差分やステータスの再取得」
 * なので、これらのキーを preventDefault してハードリロードを止め、代わりに
 * `queryClient.invalidateQueries()` で全クエリを invalidate する soft refresh を行う。
 * UI 状態は保ったままデータ（status/log/diff）だけ refetch される。他のショートカットは
 * 素通しする（各パネルは選択変更時に自前で refetch する）。
 */
function useReloadGuard() {
  const qc = useQueryClient();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!allowGlobalShortcut(e)) return;
      const isReload =
        e.key === "F5" ||
        ((e.ctrlKey || e.metaKey) && (e.key === "r" || e.key === "R"));
      if (!isReload) return;
      e.preventDefault();
      void qc.invalidateQueries();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [qc]);
}

/**
 * Ctrl/Cmd+P で閲覧モードのクイックオープンパレット（ファイル検索）を開く。
 * WebView 既定ではこのキーで印刷ダイアログが開いてしまうため、グローバルに intercept して
 * preventDefault し（印刷ダイアログは一切出さない）、代わりにパレットをトグルする。
 * パレットは閲覧モード専用なので、開くと同時に閲覧モードへ入る（既にモードなら維持）。
 * リポジトリ未オープンのときは何もしない（検索対象が無い）。
 */
function useSuppressPrintHotkey() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!allowGlobalShortcut(e)) return;
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== "p") return;
      e.preventDefault();
      const st = useAppStore.getState();
      if (!st.repoPath && !st.localTab?.startsWith("folder:")) return; // リポジトリ未オープン: 検索対象なし
      if (st.quickOpenOpen) {
        st.setQuickOpenOpen(false);
        return;
      }
      st.setBrowseMode(true);
      st.setQuickOpenOpen(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}

function useDiffModalHotkey(terminalExpanded: boolean, setTerminalExpanded: (expanded: boolean) => void) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const toggle = e.altKey && e.code === "KeyM";
      if (terminalExpanded && (e.key === "Escape" || toggle)) {
        e.preventDefault();
        e.stopPropagation();
        setTerminalExpanded(false);
        return;
      }
      if (!toggle || e.repeat) return;
      const st = useAppStore.getState();
      const el = e.target instanceof Element ? e.target : null;
      if (st.terminalOpen && st.terminalPresentation === "drawer" && !st.branchSwitching &&
          el?.closest("[data-terminal-panel]") && !document.querySelector("dialog[open], .modal.modal-open")) {
        e.preventDefault();
        e.stopPropagation();
        setTerminalExpanded(true);
        return;
      }
      if (!allowGlobalShortcut(e)) return;
      if (el?.closest("input, textarea, [contenteditable=true]") && !el.closest(".monaco-editor")) return;
      const path = st.browseMode ? st.browseSelectedPath : st.selectedFilePath;
      if (!st.diffModalOpen && (!path || document.querySelector("dialog[open], .modal.modal-open"))) return;
      e.preventDefault();
      st.setDiffModalOpen(!st.diffModalOpen);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [terminalExpanded, setTerminalExpanded]);
}

/**
 * Ctrl+O で「リポジトリを開く」モーダルを開く。
 * モーダル側は開いた時点で最近使ったリポジトリの検索にフォーカスする。
 */
function useOpenRepoHotkey() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!allowGlobalShortcut(e)) return;
      if (!e.ctrlKey || e.shiftKey || e.altKey) return;
      if (e.code !== "KeyO") return;
      e.preventDefault();
      useAppStore.getState().setRepoOpenModalOpen(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}

/**
 * Ctrl+PageUp / Ctrl+PageDown（と Alt+[ / Alt+]）でタブを切り替える。
 *
 * 文脈で対象を変える:
 *  - 「リポジトリを開く」モーダルが開いている間は、そのモーダル内のタブ
 *    （開く / クローン / 新規作成）。実際の切替はモーダル側が受ける。
 *  - 閉じているときはリポジトリタブの左右。切替は openRepo を伴うので
 *    RepoTabBar が受けて既存の楽観的切替ロジックを再利用する。
 *
 * Alt+[ / Alt+] を併設するのは、PageUp/PageDown が無い（or 押しにくい）
 * キーボードでも同じ操作ができるようにするため。
 */
function useTabCycleHotkeys() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!allowGlobalShortcut(e)) return;
      let delta = 0;
      if (e.ctrlKey && !e.altKey && e.code === "PageUp") delta = -1;
      else if (e.ctrlKey && !e.altKey && e.code === "PageDown") delta = 1;
      else if (e.altKey && !e.ctrlKey) {
        // `code`（物理キー）と `key`（実際に入力される文字）の両方を見る。
        // 配列によってはブラケットの物理位置が違い、code だけだと拾えない。
        // 逆に Alt 併用だと key が変わる環境もあるので両輪にしておく。
        if (e.code === "BracketLeft" || e.key === "[") delta = -1;
        else if (e.code === "BracketRight" || e.key === "]") delta = 1;
      }
      if (delta === 0) return;

      // Alt+キーは Windows の WebView だとウィンドウメニューの起動に食われることが
      // あり、Monaco も自前の keydown を持つ。キャプチャ段で拾って既定動作を止める。
      e.preventDefault();
      e.stopPropagation();
      const st = useAppStore.getState();
      // モーダルが開いていればモーダル内タブ、閉じていればリポジトリタブ。
      if (st.repoOpenModalOpen) st.requestRepoOpenTabCycle(delta);
      else st.requestRepoTabCycle(delta);
    };
    // capture: true = 他のハンドラ（Monaco 等）より先に受ける。
    window.addEventListener("keydown", onKey, { capture: true });
    return () => window.removeEventListener("keydown", onKey, { capture: true });
  }, []);
}

/**
 * マウスの「戻る/進む」ボタンで、閲覧したファイル（とカーソル位置）を行き来する。
 *
 * Chromium はサイドボタンを button=3（戻る）/ 4（進む）として mousedown に載せる。
 * 既定動作はブラウザ履歴の移動で、SPA では何も起きないか状態を壊すだけなので
 * preventDefault で止めてから自前の履歴を動かす。
 * `auxclick` でも同じボタンが来るため、そちらも抑止しておく。
 *
 * 閲覧モードでないときは無効（履歴はファイルビューアのものなので）。
 */
function useMouseHistoryNavigation() {
  useEffect(() => {
    const onMouseDown = (e: MouseEvent) => {
      if (e.button !== 3 && e.button !== 4) return;
      e.preventDefault();
      const st = useAppStore.getState();
      if (!st.browseMode) return;
      st.navigateBrowseHistory(e.button === 3 ? -1 : 1);
    };
    // 既定のブラウザ履歴移動を抑止する（mousedown だけだと環境によって残る）。
    const swallow = (e: MouseEvent) => {
      if (e.button === 3 || e.button === 4) e.preventDefault();
    };
    window.addEventListener("mousedown", onMouseDown);
    window.addEventListener("auxclick", swallow);
    window.addEventListener("mouseup", swallow);
    return () => {
      window.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("auxclick", swallow);
      window.removeEventListener("mouseup", swallow);
    };
  }, []);
}

/**
 * Ctrl+Shift+F でファイル内容検索パレット（VS Code 風）をトグルする。
 *
 * Monaco の Ctrl+F は「今開いているファイルの中」だけなので、リポジトリ全体を
 * 横断して探す導線を別に用意する。閲覧モードに入っていなくても開ける
 * （ヒットを選んだ時点で閲覧モードに切り替わる）。
 *
 * テキスト入力中でも動かす: Ctrl+Shift+F は入力欄で衝突する既定動作が無く、
 * 検索したいときに入力欄にフォーカスがあることが多いため。
 */
function useSearchInFilesHotkey() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!allowGlobalShortcut(e)) return;
      if (!(e.ctrlKey && e.shiftKey && e.code === "KeyF")) return;
      e.preventDefault();
      const st = useAppStore.getState();
      if (st.repoPath || st.localTab?.startsWith("folder:")) st.setSearchInFilesOpen(!st.searchInFilesOpen);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}

/**
 * GitKraken 風シェル:
 *   Top: リポジトリタブ + ツールバー（repoTabsPosition === "top"）
 *   もしくは Left: 縦 repo タブ列（repoTabsPosition === "left"、幅リサイズ可能） ｜
 *   sidebar (refs) ｜ Center( commit graph ／ detail pane )
 *
 * 高さ伝播の要点（item 1 の修正）:
 *   react-resizable-panels v4 の Panel は inline で `display:flex; height:auto`（flex-direction
 *   未指定＝row）になる。子に `h-full`(=height:100%) を使うと親の height が auto のため潰れる。
 *   そこで各 Panel に `flex-col` を付けて縦フレックスにし（lib は flex-direction を inline 指定
 *   しないので class が勝つ）、子は `flex-1 min-h-0` で埋める。これで CommitGraphPanel の
 *   scroll コンテナが実ピクセル高さを持ち、仮想化が行を描ける。この規約は DetailPane /
 *   StagingView / 縦 repo タブ列にもそのまま適用している（`h-full` は使わない）。
 *
 * 中央の表示は centerView に従う:
 *   both = グラフ／detail の分割 / tree = グラフのみ / commit = detail のみ（最大化も兼ねる）。
 */
function App() {
  const centerView = useAppStore((s) => s.centerView);
  const browseMode = useAppStore((s) => s.browseMode);
  const repoTransitionPath = useAppStore((s) => s.repoTransitionPath);
  const branchSwitching = useAppStore((s) => s.branchSwitching);
  const repoTabsPosition = useAppStore((s) => s.repoTabsPosition);
  const repoPath = useAppStore((s) => s.repoPath);
  const repoTabs = useAppStore((s) => s.repoTabs);
  const localTab = useAppStore((s) => s.localTab);
  const fileMode = localTab?.startsWith("file:") ?? false;
  const folderMode = localTab?.startsWith("folder:") ?? false;
  const dropping = useWorkspaceDrop();
  const terminalWorkspaces = useMemo(
    () => repoTabs.flatMap(tabTerminal),
    [repoTabs],
  );
  const activeTerminalWorkspace = useMemo(() => localTab ? tabTerminal(localTab)[0] ?? null : terminalWorkspaceFromRepoPath(repoPath), [repoPath, localTab]);
  const terminalOpen = useAppStore((s) => s.terminalOpen) && !fileMode;
  const terminalShell = useAppStore((s) => s.terminalShell);
  const terminalPresentation = useAppStore((s) => s.terminalPresentation);
  const [terminalPageHost, setTerminalPageHost] = useState<HTMLDivElement | null>(null);
  const [terminalExpanded, setTerminalExpanded] = useState(false);
  useEffect(() => {
    if (!terminalOpen || terminalPresentation !== "drawer") setTerminalExpanded(false);
  }, [terminalOpen, terminalPresentation]);
  const terminalPageOpen = terminalOpen && terminalPresentation === "page";
  const setTerminalOpen = useAppStore((s) => s.setTerminalOpen);
  const currentRepoQuery = useCurrentRepoQuery();
  const qc = useQueryClient();
  const repoFetching = useIsFetching({
    predicate: (query) => repoPath !== null && query.queryKey.some((part) => part === repoPath),
  });
  const startupReadyMarked = useRef(false);

  useEffect(() => {
    markStartup("react-root-mounted");
  }, []);

  // Startup readiness is intentionally a visible-paint milestone, not merely a React
  // mount. It requires the active repo identity to be confirmed, the first active
  // status/log/branch queries (plus headCommit when the detail pane is mounted) to have settled,
  // no repo-scoped fetch in flight, and
  // two animation frames so their result can actually paint. This is diagnostic only.
  useEffect(() => {
    if (startupReadyMarked.current || !repoPath || currentRepoQuery.isFetching) return;
    if (!currentRepoQuery.data || !samePath(currentRepoQuery.data.path, repoPath)) return;
    if (repoFetching > 0) return;

    const prefixes = new Set(["status", "log", "branches"]);
    const activeRelevant = qc.getQueryCache().findAll({
      predicate: (query) =>
        query.getObserversCount() > 0 &&
        query.queryKey[1] === repoPath &&
        typeof query.queryKey[0] === "string" &&
        (prefixes.has(query.queryKey[0]) || query.queryKey[0] === "headCommit"),
    });
    // The detail pane is not mounted in tree-only mode, so headCommit is optional there.
    // When it is mounted, include it in the readiness definition.
    if (activeRelevant.some((query) => query.queryKey[0] === "headCommit")) prefixes.add("headCommit");
    const settled = prefixes.size > 0 && [...prefixes].every((prefix) =>
      activeRelevant.some((query) => query.queryKey[0] === prefix && query.state.status !== "pending"),
    );
    if (!settled) return;

    let secondFrame = 0;
    const firstFrame = requestAnimationFrame(() => {
      secondFrame = requestAnimationFrame(() => {
        if (startupReadyMarked.current) return;
        startupReadyMarked.current = true;
        markStartup("react-repo-ready-paint", {
          repoPath,
          requiredQueries: [...prefixes],
          definition: "current_repo matches repoPath; active status/log/branches (and headCommit when mounted) queries settled; two RAFs completed",
        });
      });
    });
    return () => {
      cancelAnimationFrame(firstFrame);
      if (secondFrame) cancelAnimationFrame(secondFrame);
    };
  }, [currentRepoQuery.data, currentRepoQuery.isFetching, qc, repoFetching, repoPath]);

  useSuppressNativeContextMenu();
  useReloadGuard();
  useRefreshOnAppFocus();
  useDiffModalHotkey(terminalExpanded, setTerminalExpanded);
  useSuppressPrintHotkey();
  useViewBreadcrumbs();
  useGitInstallationGuide();
  useSearchInFilesHotkey();
  useOpenRepoHotkey();
  useTabCycleHotkeys();
  useMouseHistoryNavigation();
  useTerminalHotkey();
  useWorkspaceFocus();

  // タブ復元とバックエンドactiveの同期は一箇所で行う。別effectで先にsetRepoPathを
  // 呼ぶと、保存済みの複数タブを読み取る前に単一タブで上書きしてしまう。
  useAutoRestoreLastRepo(currentRepoQuery.data, currentRepoQuery.isLoading);

  const hLayout = useDefaultLayout({
    id: LAYOUT_ID_MAIN,
    panelIds: ["sidebar", "center"],
    storage: layoutStorage,
  });
  const vLayout = useDefaultLayout({
    id: LAYOUT_ID_CENTER,
    panelIds: ["graph", "detail"],
    storage: layoutStorage,
  });
  // 縦 repo タブ列（repoTabsPosition === "left" のときのみ使う）の幅の永続化。
  const shellLayout = useDefaultLayout({
    id: LAYOUT_ID_SHELL,
    panelIds: ["repoTabs", "main"],
    storage: layoutStorage,
  });
  const sidebarCenterGroup = (
    <Group
      orientation="horizontal"
      defaultLayout={fileMode ? undefined : hLayout.defaultLayout}
      onLayoutChanged={fileMode ? undefined : hLayout.onLayoutChanged}
      className="min-h-0 flex-1"
    >
      {/* 制約は px で表現（％ だと画面幅次第で意味が変わり直感に合わない）。
          min は小さく（60px）してキャップ無し＝縮小も拡大も自由。ワイド画面なら
          サイドバーを 1600px 級まで普通にドラッグできるし、不要なら細く畳める。 */}
      {!fileMode && <><Panel
        id="sidebar"
        data-workspace-scope="sidebar"
        role="region"
        aria-label={tr("app.workspaceSidebar")}
        tabIndex={-1}
        defaultSize={20}
        minSize="60px"
        className="flex min-h-0 min-w-0 flex-col"
      >
        {repoTransitionPath ? (
          <div className="flex flex-1 items-center justify-center text-xs opacity-70" role="status">{tr("app.loading")}</div>
        ) : folderMode && localTab ? <FolderSidebar key={localTab} path={tabPath(localTab)} /> : <RefSidebar />}
      </Panel>

      <Separator className="w-1 shrink-0 bg-base-300 transition-colors hover:bg-primary" />

      </>}
      <Panel key="center" id="center" defaultSize={fileMode ? 100 : 80} minSize="60px" className="flex min-h-0 min-w-0 flex-col">
        <TerminalDrawer
          workspace={activeTerminalWorkspace}
          workspaces={terminalWorkspaces}
          workspaceTransition={terminalWorkspaceFromRepoPath(repoTransitionPath)}
          shell={terminalShell}
          open={terminalOpen}
          presentation={terminalPresentation}
          pageHost={terminalPageHost}
          expanded={terminalExpanded && terminalOpen && terminalPresentation === "drawer"}
          onCollapse={() => setTerminalExpanded(false)}
          onClose={() => setTerminalOpen(false)}
        >
          <div ref={setTerminalPageHost} className={terminalPageOpen ? "flex min-h-0 flex-1 flex-col" : "hidden"} />
          <div data-workspace-scope="content" role="region" aria-label={tr("app.workspace")} tabIndex={-1}
            className={terminalPageOpen ? "hidden" : "flex min-h-0 flex-1 flex-col"}>
          {fileMode && localTab ? (
            <div data-workspace-scope="preview" tabIndex={-1} className="flex min-h-0 min-w-0 flex-1 flex-col">
              <BrowseViewer key={localTab} path={basename(tabPath(localTab))} />
            </div>
          ) : <BrowseView key={localTab ?? "repo"} active={(browseMode || folderMode) && !terminalPageOpen} busy={!!repoTransitionPath} />}
          {!localTab && !browseMode && (repoTransitionPath ? (
            <div className="flex flex-1 items-center justify-center" role="status" aria-live="polite">
              <span className="loading loading-spinner loading-sm mr-3" aria-hidden="true" />
              {tr("app.switchingRepositories")}
            </div>
          ) : centerView === "both" ? (
            <Group
              orientation="vertical"
              defaultLayout={vLayout.defaultLayout}
              onLayoutChanged={vLayout.onLayoutChanged}
              className="min-h-0 flex-1"
            >
              <Panel
                id="graph"
                defaultSize={58}
                minSize={20}
                className="flex min-h-0 min-w-0 flex-col"
              >
                <CommitGraphPanel />
              </Panel>

              <Separator
                className="h-1 shrink-0 bg-base-300 transition-colors hover:bg-primary"
                // ダブルクリックで分割を初期化（復元）。
                onDoubleClick={() => useAppStore.getState().setCenterView("both")}
              />

              <Panel
                id="detail"
                defaultSize={42}
                minSize={15}
                className="flex min-h-0 min-w-0 flex-col"
              >
                <DetailPane />
              </Panel>
            </Group>
          ) : centerView === "tree" ? (
            <CommitGraphPanel />
          ) : (
            <DetailPane />
          ))}
          </div>
        </TerminalDrawer>
      </Panel>
    </Group>
  );

  return (
    // タイトルバー（窓コントロール: 最小化/最大化/閉じる）は ErrorBoundary の外側に置き、
    // 本文の描画例外でフォールバックに差し替わっても常に生存させる（＝必ず閉じられる）。
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-base-100 text-base-content">
      <TitleBar />
      <ShortcutHelp />
      {!localTab && <GitActivityNotice />}
      {dropping && <div className="pointer-events-none fixed inset-2 z-[1000] grid place-items-center rounded-xl border-2 border-dashed border-primary bg-base-100/85">
        <div className="text-lg font-semibold">{tr("app.dropAFolderOrFileTo")}</div>
      </div>}
      <BranchSwitchGuard busy={branchSwitching}>
      <ErrorBoundary>
      {repoTabsPosition === "top" && (
        <div data-workspace-scope="repos" role="region" aria-label={tr("app.repositoryTabs")} tabIndex={-1}>
          <TopBar />
        </div>
      )}
      <GitErrorBanner />
      <PreviousCrashNotice />
      {!localTab && <BrokenDiffDriverNotice />}

      <div className="flex min-h-0 flex-1 flex-col">
        <Group
          orientation="horizontal"
          defaultLayout={repoTabsPosition === "left" ? shellLayout.defaultLayout : undefined}
          onLayoutChanged={repoTabsPosition === "left" ? shellLayout.onLayoutChanged : undefined}
          className="min-h-0 flex-1"
        >
          {repoTabsPosition === "left" && (
            <>
              <Panel id="repoTabs" data-workspace-scope="repos" role="region" aria-label={tr("app.repositoryTabs")} tabIndex={-1} defaultSize={12} minSize="60px" className="flex min-h-0 min-w-0 flex-col">
                <RepoTabBar orientation="left" />
              </Panel>
              <Separator className="w-1 shrink-0 bg-base-300 transition-colors hover:bg-primary" />
            </>
          )}
          <Panel id="main" defaultSize={repoTabsPosition === "left" ? 88 : 100} minSize="60px" className="flex min-h-0 min-w-0 flex-col">
            {sidebarCenterGroup}
          </Panel>
        </Group>
      </div>
      {!repoTransitionPath && (
        <>
          <DiffModal />
          {!localTab && <>
          <BranchDiffModal />
          <GraphModal />
          <BranchHistoryModal />
          <FanoutMergeDialog />
          <BranchOpsModal />
          <StagingModal />
          <FileHistoryModal />
          </>}
          <EditFileModal />
          <RepoSettingsModal />
          {!fileMode && <><QuickOpenPalette /><SearchInFilesPalette /></>}
        </>
      )}
      </ErrorBoundary>
      </BranchSwitchGuard>
    </div>
  );
}

export default App;
