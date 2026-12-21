import { tr } from "../../lib/i18n";
import { useEffect, useState } from "react";

import { commandLogPath, previousSessionCrashed } from "../../lib/breadcrumbs";
import { copyText } from "../../lib/clipboard";
import { CommandLogModal } from "./CommandLogModal";

/**
 * 前回のセッションが正常終了マーカーを残さずに終わっていた場合に出す通知。
 *
 * webview がクラッシュすると（Windows では `STATUS_BREAKPOINT` のエラーページになる）
 * フロントの終了処理が走らないため、終了マーカーの欠落を「異常終了」として検出できる。
 * 「何の操作が悪かったか分からない」状態を抜けるために、クラッシュ直前の git 実行と
 * 画面操作は監査ログ（JSONL）に 1 行ずつ追記されているので、その置き場所を案内する。
 *
 * 一度閉じたらそのセッション中は再表示しない（起動直後の1回だけの案内）。
 */
export function PreviousCrashNotice() {
  const [crashed, setCrashed] = useState(false);
  const [logPath, setLogPath] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const [copied, setCopied] = useState(false);
  const [logOpen, setLogOpen] = useState(false);

  useEffect(() => {
    let alive = true;
    void (async () => {
      const didCrash = await previousSessionCrashed();
      if (!alive || !didCrash) return;
      setCrashed(true);
      setLogPath(await commandLogPath());
    })();
    return () => {
      alive = false;
    };
  }, []);

  // 通知を閉じてもモーダルが開いている間は消さない（読んでいる途中で消えないように）。
  if ((!crashed || dismissed) && !logOpen) return null;
  if ((!crashed || dismissed) && logOpen) {
    return <CommandLogModal onClose={() => setLogOpen(false)} />;
  }

  return (
    <div className="flex items-start gap-2 border-b border-warning/40 bg-warning/10 px-3 py-2 text-xs">
      <span aria-hidden="true">⚠</span>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="font-semibold">
          {tr("previousCrashNotice.thePreviousSessionDidNotExit")}
        </span>
        <span className="opacity-80">
          {tr("previousCrashNotice.theLastGitCommandUiAction")}
        </span>
        {logPath && (
          <span className="break-all font-mono opacity-70">{logPath}</span>
        )}
      </div>
      {/* パスを案内するだけでなく、その場で開いて読めるようにする（中身はテキストなので
          Monaco で十分。別エディタを開く手間が要らない）。 */}
      <button
        type="button"
        className="btn btn-xs btn-primary shrink-0"
        onClick={() => setLogOpen(true)}
      >
        {tr("previousCrashNotice.openLog")}
      </button>
      {logPath && (
        <button
          type="button"
          className="btn btn-xs btn-ghost shrink-0"
          onClick={() => {
            void copyText(logPath).then(() => setCopied(true));
          }}
        >
          {copied ? tr("previousCrashNotice.copied") : tr("browseExplorer.copyPath")}
        </button>
      )}
      <button
        type="button"
        className="btn btn-circle btn-xs btn-ghost shrink-0"
        aria-label={tr("browseSpreadsheetView.close")}
        title={tr("browseSpreadsheetView.close")}
        onClick={() => setDismissed(true)}
      >
        ✕
      </button>
      {logOpen && <CommandLogModal onClose={() => setLogOpen(false)} />}
    </div>
  );
}
