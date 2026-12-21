import { invoke } from "@tauri-apps/api/core";

/**
 * 画面操作の足跡（breadcrumb）をバックエンドの監査ログ（JSONL）に即時追記する。
 *
 * **なぜバックエンドに投げるのか**: webview がクラッシュすると（Windows では
 * `STATUS_BREAKPOINT` のエラーページになる）JS 側に溜めた情報は丸ごと消えるため、
 * console.log やメモリ上のリングバッファでは「クラッシュ直前に何をしていたか」が
 * 一切残らない。Rust 側で 1 行ずつ append しておけば、落ちた後でもログに残る。
 *
 * 記録は best-effort。失敗しても UI の処理を止めてはいけないので、例外は握り潰す。
 * Tauri 外（ブラウザで開いた開発時など）では invoke が失敗するのでそのまま無視される。
 *
 * **detail にファイル内容や認証情報を入れてはならない**（会社データ保護）。
 * パス・操作名・件数程度に留める。長い文字列はバックエンド側でカットされる。
 */
export function breadcrumb(action: string, detail?: string): void {
  void invoke("log_ui_event", { action, detail }).catch(() => {
    // ログ失敗で本処理を止めない。
  });
}

/** スタックを数行に切り詰める（ログを読める長さに保つ）。 */
function shortStack(stack: string | undefined, lines = 4): string {
  if (!stack) return "";
  return stack
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, lines)
    .join(" < ");
}

/** unknown な throw 値から人が読める要約を作る。 */
function describeError(value: unknown): string {
  if (value instanceof Error) {
    const stack = shortStack(value.stack);
    return stack ? `${value.name}: ${value.message} @ ${stack}` : `${value.name}: ${value.message}`;
  }
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/** WebView / Monaco が通常のキャンセルや再レイアウト時に投げる既知のノイズ。 */
function isBenignRuntimeNoise(value: unknown): boolean {
  const text = (typeof value === "string" ? value : describeError(value)).toLowerCase();
  return (
    text.includes("resizeobserver loop completed with undelivered notifications") ||
    text.includes("resizeobserver loop limit exceeded") ||
    text.includes("missing requesthandler or method: dohover") ||
    text.includes("canceled: canceled")
  );
}

/** 二重インストール防止。 */
let errorLoggingInstalled = false;

/**
 * 素の JS エラーを監査ログに残す。**アプリ起動時に 1 度だけ呼ぶ。**
 *
 * ErrorBoundary が拾えるのは React の描画中に throw された例外だけで、
 * イベントハンドラ内の例外・非同期処理の失敗・Promise の未処理 rejection は
 * 素通りする。webview がクラッシュすると console も消えるため、
 * 「落ちる前に何のエラーが出ていたか」を残すにはここで拾って append するしかない。
 *
 * ログに入れるのはメッセージ・発生位置・スタック先頭のみ。
 * ファイル内容や認証情報は入れない（会社データ保護）。
 */
export function installErrorLogging(): void {
  if (errorLoggingInstalled || typeof window === "undefined") return;
  errorLoggingInstalled = true;

  window.addEventListener("error", (e: ErrorEvent) => {
    if (isBenignRuntimeNoise(e.error ?? e.message)) return;
    // リソース読み込み失敗（img/script 等）は e.error を持たず target が要素になる。
    const where = e.filename ? `${e.filename}:${e.lineno}:${e.colno}` : "";
    const detail = e.error ? describeError(e.error) : e.message || "unknown error";
    breadcrumb("jsError", where ? `${detail} (${where})` : detail);
  });

  window.addEventListener("unhandledrejection", (e: PromiseRejectionEvent) => {
    if (isBenignRuntimeNoise(e.reason)) {
      e.preventDefault();
      return;
    }
    breadcrumb("unhandledRejection", describeError(e.reason));
  });

  // console.error も拾う（ライブラリが throw せずに error だけ出すケースを取りこぼさない）。
  // 元の console.error は必ず呼ぶ。ログ処理自体が失敗しても本処理を止めない。
  const originalConsoleError = console.error.bind(console);
  console.error = (...args: unknown[]) => {
    originalConsoleError(...args);
    try {
      const text = args
        .map((a) => (a instanceof Error ? describeError(a) : typeof a === "string" ? a : ""))
        .filter(Boolean)
        .join(" ");
      if (text && !isBenignRuntimeNoise(text)) breadcrumb("consoleError", text);
    } catch {
      // ログ失敗は無視（console.error の中で例外を投げない）。
    }
  };
}

/** 前回のセッションが正常終了マーカーを残さず終わっていたか（＝クラッシュ疑い）。 */
export function previousSessionCrashed(): Promise<boolean> {
  return invoke<boolean>("previous_session_crashed").catch(() => false);
}

/** 監査ログファイルの絶対パス（未設定・Tauri 外なら null）。 */
export function commandLogPath(): Promise<string | null> {
  return invoke<string | null>("command_log_path").catch(() => null);
}

/**
 * 監査ログの末尾をテキストで取得する（アプリ内で開いて読む用）。
 * ログは 5MB でローテーションするので、末尾だけ（既定 512KB）返る。
 */
export function commandLogTail(maxBytes?: number): Promise<string> {
  return invoke<string>("command_log_tail", { maxBytes: maxBytes ?? null }).catch(() => "");
}

/** 正常終了マーカーを書く（ウィンドウを閉じる直前に呼ぶ）。 */
export function markCleanShutdown(): Promise<void> {
  return invoke<void>("mark_clean_shutdown").catch(() => undefined);
}
