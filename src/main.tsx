import { activeLocale } from "./lib/i18n";
import React from "react";
import ReactDOM from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { invoke, isTauri } from "@tauri-apps/api/core";
import App from "./App";
import { NotInTauriNotice } from "./ui/common/NotInTauriNotice";
import { initTheme } from "./ui/common/theme";
import { installUiZoomShortcuts } from "./lib/uiZoomShortcuts";
import { initUiScale } from "./lib/uiScale";
import { getStoredEditorSettings } from "./lib/editorSettings";
import { setEditorOptions } from "./surfaces/MonacoDiffSurface";
import { installErrorLogging } from "./lib/breadcrumbs";
import { markStartup, startupEpochMs, startupState } from "./lib/startupTiming";
import "./index.css";

document.documentElement.lang = activeLocale;

// Imports above are intentionally static: this body marker therefore measures the ESM
// module graph's evaluation/instantiation after the pre-module html-entry marker.
markStartup("js-main-body");

// 素の JS エラー（イベントハンドラ内の例外 / 未処理 rejection / console.error）を
// 監査ログへ残す。React の ErrorBoundary は描画中の例外しか拾えず、webview が
// クラッシュすると console も消えるため、最初に仕込んでおく必要がある。
installErrorLogging();
// 起動時に保存済みテーマを適用（data-theme + Monaco 同期）。描画前に呼んでフラッシュを防ぐ。
initTheme();
initUiScale();
const removeZoomShortcuts = installUiZoomShortcuts();
if (import.meta.hot) import.meta.hot.dispose(removeZoomShortcuts);
// 保存済みのエディタ設定（フォントサイズ等）を Monaco の既定値として反映。
// Monaco は canvas 描画で CSS 変数の恩恵を受けないため、ここでも明示的に初期化する。
setEditorOptions(getStoredEditorSettings());

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // git 操作は「叩けば結果が変わる」ものが多く、ウィンドウ再フォーカスでの
      // 自動再取得はチラつきの元になるので切っておく。invalidate は各 mutation 側で明示する。
      refetchOnWindowFocus: false,
      retry: false,
    },
  },
});

// Tauri webview 内かどうか。素のブラウザでは __TAURI_INTERNALS__ が無く invoke() が
// クラッシュするので、その場合はアプリ本体（＝クエリを発火する App）を一切マウントしない。
// isTauri() が使えない古い版に備えたフォールバックも用意する。
function runningInTauri(): boolean {
  try {
    return isTauri();
  } catch {
    return typeof (window as unknown as { __TAURI_INTERNALS__?: unknown })
      .__TAURI_INTERNALS__ !== "undefined";
  }
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    {runningInTauri() ? (
      <QueryClientProvider client={queryClient}>
        <App />
      </QueryClientProvider>
    ) : (
      <NotInTauriNotice />
    )}
  </React.StrictMode>,
);

// This is deliberately observed asynchronously so measuring native setup does not delay
// the first React render. The timestamp itself was captured by the Tauri setup hook.
if (runningInTauri()) {
  void invoke<{ runEntryMs: number; setupMs: number }>("startup_native_timing").then((native) => {
    const timing = startupState();
    const htmlEntry = timing?.marks["html-entry"];
    if (!timing || !htmlEntry || native.setupMs <= 0) return;
    const htmlEntryEpochMs = startupEpochMs(htmlEntry);
    markStartup("native-setup-observed", {
      nativeRunEntryEpochMs: native.runEntryMs,
      nativeSetupEpochMs: native.setupMs,
      htmlEntryEpochMs,
      runEntryToHtmlMs: native.runEntryMs > 0 ? htmlEntryEpochMs - native.runEntryMs : null,
      setupToHtmlMs: htmlEntryEpochMs - native.setupMs,
    });
  }).catch(() => {
    // Diagnostic command is optional for older development binaries.
  });
}
