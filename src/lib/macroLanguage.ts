/**
 * マクロ差分ビュー（MacroDiffView）で使う Monaco の言語 id を localStorage に永続化する
 * 軽量ヘルパ。terminalShell.ts と同じ形（pure / framework-agnostic）。
 * VBA は Monaco 標準の "vb"(Visual Basic) が最も近いため既定。拡張子(.bas)からの
 * 自動判定は plaintext になってしまうので、ここで明示指定する。
 */

const STORAGE_KEY = "gitgui.macroLanguage";
const DEFAULT_LANGUAGE = "vb";

export function getMacroLanguage(): string {
  if (typeof localStorage !== "undefined") {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (typeof stored === "string" && stored.length > 0) return stored;
  }
  return DEFAULT_LANGUAGE;
}

export function setMacroLanguage(lang: string): string {
  if (typeof localStorage !== "undefined") {
    localStorage.setItem(STORAGE_KEY, lang);
  }
  return lang;
}
