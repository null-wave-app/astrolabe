import { tr } from "../../lib/i18n";
import { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";

import { useAppStore } from "../../store/app";
import { useWorkspaceKind } from "../../lib/workspaceKind";
import { useTitleBarShortcuts } from "../../lib/titleBarShortcuts";
import { SettingsModal } from "./SettingsModal";
import { FileSearchButton, FullTextSearchButton } from "./WorkspaceSearchButtons";


const appWindow = getCurrentWindow();

/**
 * ネイティブ装飾を消したフレームレスウィンドウ（tauri.conf.json: decorations:false）用の
 * カスタムタイトルバー。ブランド（✦ Astrolabe）+ 共通アクション（検索/設定など）+
 * ウィンドウ操作（最小化/最大化・復元/閉じる）をここに集約する。
 *
 * ドラッグ: バー全体に `data-tauri-drag-region` を付け、ボタン等の対話要素は
 * `onMouseDown` で `stopPropagation` してドラッグ判定に食われないようにする
 * （Tauri はドラッグ開始判定を mousedown イベントで行うため）。
 */
function WindowControls() {
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    let unlisten: (() => void) | undefined;

    appWindow.isMaximized().then(setMaximized).catch(() => {});

    appWindow
      .onResized(() => {
        appWindow.isMaximized().then(setMaximized).catch(() => {});
      })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});

    return () => unlisten?.();
  }, []);

  const stop = (e: React.MouseEvent) => e.stopPropagation();

  // ウィンドウ操作ボタン共通のクラス。`inline-flex` + 明示 `h-full w-12` で
  // ホバー背景の当たり判定をボタン自身の矩形ぴったりに固定する（バー全体や
  // ドラッグ領域ににじまないよう、余白/マージンをこの矩形の外に一切出さない）。
  //
  // ⚠️ `h-full` が効くのは「祖先チェーンが途切れず definite height を継承している」
  // 場合だけ。以前はこのコンポーネントの外側（TitleBar 側）に
  // `<div onMouseDown={...}>` という高さ指定なしの素の div が挟まっており、そこで
  // height の連鎖が切れてボタンが auto 高さ（内容ぴったり）になり、隣の ⚙/terminal
  // ボタン（`h-full` が正しく効く並び）とサイズがズレて見えていた（ホバー枠が
  // ずれる/はみ出すバグの実体）。そのため stopPropagation はこのコンポーネント自身の
  // ルート div に持たせ、余計な高さ無指定ラッパーを挟まないようにする。
  const controlBtnBase =
    "inline-flex h-full w-12 shrink-0 items-center justify-center text-base-content/70 transition-colors";

  return (
    // 個々のボタンだけがホバー色を持ち、このラッパー自体には背景/ホバーを一切付けない
    // （data-tauri-drag-region 側ににじまないようにするため）。
    // onMouseDown はここ（h-full が効く実サイズ確定済みのルート）に直接付け、ドラッグ
    // 領域判定に食われないようにする（TitleBar 側で余計なラッパー div を挟まない）。
    <div className="flex h-full shrink-0 items-center" onMouseDown={stop}>
      <button
        type="button"
        aria-label={tr("titleBar.minimize")}
        title={tr("titleBar.minimize")}
        className={`${controlBtnBase} hover:bg-base-content/10 hover:text-base-content`}
        onMouseDown={stop}
        onClick={() => void appWindow.minimize()}
      >
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" className="h-2.5 w-2.5" fill="none">
          <line x1="1" y1="5" x2="9" y2="5" stroke="currentColor" strokeWidth="1" />
        </svg>
      </button>
      <button
        type="button"
        aria-label={maximized ? tr("titleBar.restoreOriginalSize") : tr("titleBar.maximize")}
        title={maximized ? tr("titleBar.restoreOriginalSize") : tr("titleBar.maximize")}
        className={`${controlBtnBase} hover:bg-base-content/10 hover:text-base-content`}
        onMouseDown={stop}
        onClick={() => void appWindow.toggleMaximize()}
      >
        {maximized ? (
          <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" className="h-2.5 w-2.5" fill="none">
            <rect x="2.5" y="1.5" width="6" height="6" stroke="currentColor" strokeWidth="1" />
            <path d="M1.5 3.5V8.5H6.5" stroke="currentColor" strokeWidth="1" fill="none" />
          </svg>
        ) : (
          <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" className="h-2.5 w-2.5" fill="none">
            <rect x="1" y="1" width="8" height="8" stroke="currentColor" strokeWidth="1" />
          </svg>
        )}
      </button>
      <button
        type="button"
        aria-label={tr("browseSpreadsheetView.close")}
        title={tr("browseSpreadsheetView.close")}
        // Astrolabe テーマは --color-error を意図的に赤ではなく紫寄りの色に再定義している
        // （index.css 参照: 世界観を壊さない配色のため）。しかし閉じるボタンのホバーは
        // OS 標準の慣習どおり「赤み」で読めないと誤操作しやすいため、テーマの
        // error セマンティックカラーではなく明示的な赤を使う（テーマに依存させない）。
        className={`${controlBtnBase} hover:bg-red-600 hover:text-white`}
        onMouseDown={stop}
        onClick={() => void appWindow.close()}
      >
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" className="h-2.5 w-2.5" fill="none">
          <line x1="1" y1="1" x2="9" y2="9" stroke="currentColor" strokeWidth="1" />
          <line x1="9" y1="1" x2="1" y2="9" stroke="currentColor" strokeWidth="1" />
        </svg>
      </button>
    </div>
  );
}

export function TitleBar() {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const workspaceKind = useWorkspaceKind();
  const shortcuts = useTitleBarShortcuts();
  const terminalOpen = useAppStore((s) => s.terminalOpen);
  const toggleTerminal = useAppStore((s) => s.toggleTerminal);
  const openBranchDiff = useAppStore((s) => s.openBranchDiff);
  const canSearch = workspaceKind === "repo" || workspaceKind === "folder";
  const showFileSearch = canSearch && shortcuts.fileSearch;
  const showFullTextSearch = canSearch && shortcuts.fullTextSearch;
  const showBranchDiff = workspaceKind === "repo" && shortcuts.branchDiff;
  const showTerminal = (workspaceKind === "repo" || workspaceKind === "folder") && shortcuts.terminal;

  // data-tauri-drag-region は Windows で「ただのクリックでもドラッグが張り付き、
  // mouseup 後もウィンドウが追従し続ける」不具合がある。代わりに mousedown →
  // 一定距離(4px)動いて初めて startDragging() を呼ぶ手動ドラッグにする。移動なしの
  // クリックでは startDragging を呼ばないので張り付かない。
  const startWindowDrag = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    if ((e.target as Element).closest('.modal, [role="dialog"]')) return;
    const startX = e.screenX;
    const startY = e.screenY;
    const onMove = (ev: MouseEvent) => {
      if (Math.abs(ev.screenX - startX) <= 4 && Math.abs(ev.screenY - startY) <= 4) return;
      cleanup();
      // A drag that started on a toolbar button must not activate that button.
      const suppressClick = (click: MouseEvent) => {
        click.preventDefault();
        click.stopImmediatePropagation();
      };
      window.addEventListener("click", suppressClick, { capture: true, once: true });
      const clearClick = () => window.removeEventListener("click", suppressClick, true);
      window.addEventListener("mousedown", clearClick, { once: true, capture: true });
      void appWindow.startDragging().catch(clearClick);
    };
    const cleanup = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", cleanup);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", cleanup);
  };

  return (
    // relative z-[1000]: DaisyUI の .modal は z-index:999。拡大モーダルを開いても
    // タイトルバー上端(32px)をモーダルより前面に保ち、ドラッグ領域を生かす
    // （モーダル表示後に読みやすい位置へウィンドウを動かせるようにするため）。
    <div
      onMouseDown={startWindowDrag}
      className="relative z-[1000] flex h-8 shrink-0 select-none items-center justify-between bg-base-200"
    >
      <div className="flex min-w-0 items-center gap-1.5 pl-3 text-sm font-semibold text-primary">
        <span aria-hidden="true">✦</span>
        <span className="truncate">Astrolabe</span>
      </div>

      <div className="flex h-full items-center">
        {showFileSearch && <FileSearchButton />}
        {showFullTextSearch && <FullTextSearchButton />}

        {/* ブランチ差分ビューアーを開く（グローバルアクション）。opts 無しで呼ぶので
            直前のキャッシュ状態（選択ブランチ・確定結果・選択ファイル等）をそのまま表示する。 */}
        {showBranchDiff && <button
          type="button"
          className="flex h-full shrink-0 items-center gap-1 px-2.5 text-xs text-base-content/70 transition-colors hover:bg-base-content/10 hover:text-base-content"
          title={tr("titleBar.branchDiffViewer")}
          aria-label={tr("settingsModal.compareBranches")}
          onClick={() => openBranchDiff()}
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
          >
            <circle cx="6" cy="6" r="2.5" />
            <circle cx="6" cy="18" r="2.5" />
            <circle cx="18" cy="18" r="2.5" />
            <path d="M6 8.5v7" />
            <path d="M18 15.5V12a4 4 0 0 0-4-4H9" />
            <path d="M11 6l-2 2 2 2" />
          </svg>
          <span>{tr("settingsModal.compareBranches")}</span>
        </button>}

        {/* ⚙ / >_ もウィンドウ操作ボタンと同じ「ぴったりの矩形ホバー」パターンに揃える
            （daisyui btn-circle は --size ベースでアイコン/文字幅とズレることがあり、
            バー全体の中でホバー範囲だけ違う形・大きさに見えてしまうため）。 */}
        {showTerminal && <button
          type="button"
          aria-pressed={terminalOpen}
          className={`flex h-full w-9 shrink-0 items-center justify-center font-mono text-xs transition-colors ${
            terminalOpen
              ? "bg-primary text-primary-content"
              : "text-base-content/70 hover:bg-base-content/10 hover:text-base-content"
          }`}
          title={tr("settingsModal.terminalCtrl")}
          aria-label={tr("titleBar.terminal")}
          data-terminal-toggle
          onClick={() => {
            toggleTerminal();
          }}
        >
          &gt;_
        </button>}

        <button
          type="button"
          className="flex h-full w-9 shrink-0 items-center justify-center text-base-content/70 transition-colors hover:bg-base-content/10 hover:text-base-content"
          title={tr("titleBar.appSettings")}
          aria-label={tr("titleBar.appSettings")}
          onClick={() => setSettingsOpen(true)}
        >
          <svg
            xmlns="http://www.w3.org/2000/svg"
            className="h-4 w-4"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
          </svg>
        </button>

        <WindowControls />
      </div>

      <SettingsModal open={settingsOpen} onClose={() => setSettingsOpen(false)} />
    </div>
  );
}
