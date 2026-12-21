import { tr } from "../../lib/i18n";
/**
 * Tauri webview 外（素のブラウザで localhost:1420 を直接開いた等）で表示する案内。
 * この状態では window.__TAURI_INTERNALS__ が無く、invoke() が
 * "Cannot read properties of undefined (reading 'invoke')" でクラッシュするため、
 * アプリ本体を一切マウントせずこの画面を出す（＝クエリも一切発火しない）。
 */
export function NotInTauriNotice() {
  return (
    <div className="flex h-screen w-screen items-center justify-center bg-base-100 p-8 text-base-content">
      <div className="max-w-xl rounded-lg border border-base-300 bg-base-200 p-6 text-center">
        <h1 className="mb-3 text-lg font-semibold">{tr("notInTauriNotice.launchAsTheDesktopVersion")}</h1>
        <p className="text-sm leading-relaxed opacity-80">
          {tr("notInTauriNotice.launchThisAppAsADesktop")}{" "}
          <code className="rounded bg-base-300 px-1.5 py-0.5 font-mono">npm run tauri dev</code>{" "}
          {tr("notInTauriNotice.andUseTheNativeWindowThat")}
        </p>
      </div>
    </div>
  );
}
