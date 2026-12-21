// クリップボードコピーの共通ヘルパ。フレームワーク非依存（React に依存しない）。
//
// note: Tauri の webview 上で navigator.clipboard.writeText がいつか許可されなくなる
// （webview のセキュリティポリシー変更等）ようなら、@tauri-apps/plugin-clipboard-manager
// の writeText に切り替える。その場合もこの関数のシグネチャ（Promise<void>）は
// 変えずに済むはずなので、呼び出し側の変更は不要にする。

/**
 * テキストをクリップボードへコピーする。
 *
 * 主経路は `navigator.clipboard.writeText`。それが存在しない/例外を投げる環境
 * （古い webview、権限拒否など）向けに、非表示 textarea + `document.execCommand("copy")`
 * のフォールバックを持つ。両方失敗しても例外は投げず、呼び出し側は待たずに
 * fire-and-forget できる（コピー失敗はユーザー体験上致命的ではないため）。
 */
export async function copyText(text: string): Promise<void> {
  try {
    const clipboard = typeof navigator !== "undefined" ? navigator.clipboard : undefined;
    if (clipboard && typeof clipboard.writeText === "function") {
      await clipboard.writeText(text);
      return;
    }
    throw new Error("navigator.clipboard unavailable");
  } catch {
    fallbackCopy(text);
  }
}

function fallbackCopy(text: string): void {
  if (typeof document === "undefined") return;
  try {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    // 画面外に置きつつフォーカス/選択はできるようにする。
    textarea.style.position = "fixed";
    textarea.style.top = "-1000px";
    textarea.style.left = "-1000px";
    textarea.style.opacity = "0";
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    document.execCommand("copy");
    document.body.removeChild(textarea);
  } catch {
    // これ以上のフォールバックは無し。コピー失敗を静かに諦める。
  }
}
