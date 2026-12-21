import { tr } from "../../lib/i18n";
import { Component, type ErrorInfo, type ReactNode } from "react";

import { breadcrumb } from "../../lib/breadcrumbs";

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
}

/**
 * アプリ全体を包む軽量エラーバウンダリ。React の描画例外（例: エラー詳細モーダルに
 * 想定外の値が来た等）で webview 全体が白画面クラッシュするのを防ぎ、フォールバック UI
 * （説明＋リロード）に差し替える。クラスコンポーネントでしか componentDidCatch を
 * 実装できないため、ここだけ class で書く。
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    // 開発時のデバッグ用（本番でも console には出す）。
    console.error("ErrorBoundary caught:", error, info.componentStack);
    // console はアプリが落ちると残らないので、監査ログにも1行残す。
    // メッセージと直近のコンポーネントスタックだけ（ファイル内容は含めない）。
    const stackHead = (info.componentStack ?? "")
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean)
      .slice(0, 5)
      .join(" < ");
    breadcrumb("renderError", `${String(error?.message ?? error)} @ ${stackHead}`);
  }

  private handleReset = () => {
    this.setState({ error: null });
  };

  private handleReload = () => {
    if (typeof location !== "undefined") location.reload();
  };

  render() {
    if (this.state.error) {
      return (
        <div className="flex min-h-0 w-full flex-1 flex-col items-center justify-center gap-4 bg-base-100 p-6 text-center text-base-content">
          <div className="text-lg font-semibold">{tr("errorBoundary.somethingWentWrongWhileDisplayingThis")}</div>
          <p className="max-w-md text-sm opacity-70">
            {tr("errorBoundary.anErrorOccurredWhileRenderingThe")}
          </p>
          <pre className="max-h-40 max-w-xl overflow-auto whitespace-pre-wrap break-all rounded-md bg-base-200 p-3 text-left text-xs">
            {String(this.state.error?.message ?? this.state.error ?? "")}
          </pre>
          <div className="flex gap-2">
            <button type="button" className="btn btn-sm btn-neutral" onClick={this.handleReset}>
              {tr("browseSpreadsheetView.close")}
            </button>
            <button type="button" className="btn btn-sm btn-primary" onClick={this.handleReload}>
              {tr("commandLogModal.reload")}
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
