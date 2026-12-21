import { setCodeSurfaceTheme } from "../../surfaces/MonacoDiffSurface";
import { applyCustomThemes, getCustomThemes } from "../../lib/customThemes";

// index.css は `themes: all;`。ここには DaisyUI v5 の全ビルトインテーマ名を
// ハードコードしてプレビューピッカーに並べる（dark を先頭・既定に）。
export const THEMES = [
  "astrolabe",
  "dark",
  "light",
  "cupcake",
  "bumblebee",
  "emerald",
  "corporate",
  "synthwave",
  "retro",
  "cyberpunk",
  "valentine",
  "halloween",
  "garden",
  "forest",
  "aqua",
  "lofi",
  "pastel",
  "fantasy",
  "wireframe",
  "black",
  "luxury",
  "dracula",
  "cmyk",
  "autumn",
  "business",
  "acid",
  "lemonade",
  "night",
  "coffee",
  "winter",
  "dim",
  "nord",
  "sunset",
  "caramellatte",
  "abyss",
  "silk",
] as const;

/**
 * テーマ名。ビルトインのほか、ユーザー登録のカスタムテーマ名（任意文字列）も入る。
 * カスタムは実行時に <style> で `[data-theme="<name>"]` を注入して増やす
 * （lib/customThemes.ts）。型は string を許し、実在チェックは保存/読込時に行う。
 */
export type ThemeName = (typeof THEMES)[number] | (string & {});

/** ビルトイン + 登録済みカスタムの全テーマ名（ピッカーに並べる順）。 */
export function allThemeNames(): string[] {
  return [...THEMES, ...getCustomThemes().map((t) => t.name)];
}

/**
 * エディタ(Monaco)テーマ。
 * - "auto-vs": UI dark→vs-dark / UI light→vs
 * - "auto-hc": UI dark→hc-black / UI light→hc-light
 * - 明示指定はそのまま適用。
 */
export const EDITOR_THEMES = [
  "auto-vs",
  "auto-hc",
  "vs-dark",
  "vs",
  "hc-black",
  "hc-light",
] as const;
export type EditorTheme = (typeof EDITOR_THEMES)[number];

const STORAGE_KEY = "gitgui.theme";
const DEFAULT_THEME: ThemeName = "astrolabe";
const EDITOR_STORAGE_KEY = "gitgui.editorTheme";
const DEFAULT_EDITOR_THEME: EditorTheme = "auto-vs";

export function getStoredTheme(): ThemeName {
  if (typeof localStorage !== "undefined") {
    const t = localStorage.getItem(STORAGE_KEY);
    // ビルトインだけでなく、登録済みカスタムテーマ名も有効な保存値として受ける
    // （カスタムを選んで再起動したときに既定へ戻ってしまわないように）。
    if (t && allThemeNames().includes(t)) return t as ThemeName;
  }
  return DEFAULT_THEME;
}

export function getStoredEditorTheme(): EditorTheme {
  if (typeof localStorage !== "undefined") {
    const t = localStorage.getItem(EDITOR_STORAGE_KEY);
    // 旧値 "auto" → "auto-vs" へ移行。
    if (t === "auto") return "auto-vs";
    if (t && (EDITOR_THEMES as readonly string[]).includes(t)) return t as EditorTheme;
  }
  return DEFAULT_EDITOR_THEME;
}

// モジュールローカルに現在のエディタテーマ設定を保持（syncMonacoTheme が参照）。
let currentEditorTheme: EditorTheme = getStoredEditorTheme();

/**
 * Monaco をグローバルに同期する。
 * - editorTheme が明示指定（"auto" 以外）ならそれを優先。
 * - "auto" のときは data-theme 適用後に解決された color-scheme（DaisyUI が各テーマに
 *   設定する `color-scheme: dark|light`）から vs-dark/vs を導く。
 * setCodeSurfaceTheme → monaco.editor.setTheme なので開いている diff も即反映される。
 */
function syncMonacoTheme(): void {
  // 明示指定（"auto-*" 以外）はそのまま。
  if (currentEditorTheme !== "auto-vs" && currentEditorTheme !== "auto-hc") {
    setCodeSurfaceTheme(currentEditorTheme);
    return;
  }
  let scheme = "dark";
  if (typeof document !== "undefined") {
    scheme = getComputedStyle(document.documentElement).colorScheme || "dark";
  }
  const isDark = scheme.split(/\s+/)[0] === "dark" || scheme.includes("dark");
  if (currentEditorTheme === "auto-hc") {
    setCodeSurfaceTheme(isDark ? "hc-black" : "hc-light");
  } else {
    setCodeSurfaceTheme(isDark ? "vs-dark" : "vs");
  }
}

/** UI テーマを適用（data-theme 設定 + localStorage 永続化 + Monaco 同期）。 */
export function applyTheme(theme: ThemeName): void {
  if (typeof document !== "undefined") {
    document.documentElement.setAttribute("data-theme", theme);
  }
  if (typeof localStorage !== "undefined") {
    localStorage.setItem(STORAGE_KEY, theme);
  }
  syncMonacoTheme();
}

/** エディタ(Monaco)テーマを設定（永続化 + 即同期）。 */
export function setEditorTheme(theme: EditorTheme): void {
  currentEditorTheme = theme;
  if (typeof localStorage !== "undefined") {
    localStorage.setItem(EDITOR_STORAGE_KEY, theme);
  }
  syncMonacoTheme();
}

/** 起動時: 保存済み UI テーマ + エディタテーマを適用（Monaco も同期）。 */
export function initTheme(): ThemeName {
  // カスタムテーマの CSS を**テーマ適用より先に**注入する。後だと、保存されていた
  // カスタムテーマを適用した瞬間に定義が無く、色が付かないまま描画される。
  applyCustomThemes();
  currentEditorTheme = getStoredEditorTheme();
  const theme = getStoredTheme();
  applyTheme(theme); // 内部で syncMonacoTheme() 済み
  return theme;
}
