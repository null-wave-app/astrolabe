/**
 * Monaco エディタ専用の設定。
 *
 * WebView 全体の倍率とは別に、Monaco の基準フォントサイズ等を保存する。
 *
 * Pure/framework-agnostic: no React, no Zustand（uiScale.ts と同じ方針）。
 */

export type WordWrap = "on" | "off";
export type TabSize = 2 | 4 | 8;

export interface EditorSettings {
  /** Monaco のフォントサイズ (px)。既定 13。 */
  fontSize: number;
  /** 折り返し。既定 off。 */
  wordWrap: WordWrap;
  /** ミニマップ表示。既定 false（狭いペインでの幅節約のため）。 */
  minimap: boolean;
  /** タブ幅（スペース換算）。既定 4。 */
  tabSize: TabSize;
}

const STORAGE_KEY = "gitgui.editorSettings";

const MIN_FONT_SIZE = 8;
const MAX_FONT_SIZE = 32;

export const DEFAULT_EDITOR_SETTINGS: EditorSettings = {
  fontSize: 13,
  wordWrap: "off",
  minimap: false,
  tabSize: 4,
};

function clampFontSize(n: number): number {
  if (!Number.isFinite(n)) return DEFAULT_EDITOR_SETTINGS.fontSize;
  return Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, Math.round(n)));
}

function sanitizeTabSize(n: unknown): TabSize {
  return n === 2 || n === 4 || n === 8 ? n : DEFAULT_EDITOR_SETTINGS.tabSize;
}

function sanitizeWordWrap(v: unknown): WordWrap {
  return v === "on" || v === "off" ? v : DEFAULT_EDITOR_SETTINGS.wordWrap;
}

/** 未知の入力（localStorage の壊れた JSON 等）から安全な EditorSettings を作る。 */
function sanitize(partial: Partial<Record<keyof EditorSettings, unknown>>): EditorSettings {
  return {
    fontSize:
      typeof partial.fontSize === "number"
        ? clampFontSize(partial.fontSize)
        : DEFAULT_EDITOR_SETTINGS.fontSize,
    wordWrap: sanitizeWordWrap(partial.wordWrap),
    minimap: typeof partial.minimap === "boolean" ? partial.minimap : DEFAULT_EDITOR_SETTINGS.minimap,
    tabSize: sanitizeTabSize(partial.tabSize),
  };
}

/** 永続化済みのエディタ設定を読む（無ければ既定値）。 */
export function getStoredEditorSettings(): EditorSettings {
  if (typeof localStorage === "undefined") return { ...DEFAULT_EDITOR_SETTINGS };

  const raw = localStorage.getItem(STORAGE_KEY);
  if (!raw) return { ...DEFAULT_EDITOR_SETTINGS };

  try {
    const parsed = JSON.parse(raw) as Partial<Record<keyof EditorSettings, unknown>>;
    return sanitize(parsed);
  } catch {
    return { ...DEFAULT_EDITOR_SETTINGS };
  }
}

/** エディタ設定を永続化する（localStorage のみ。Monaco への適用は呼び出し側の責務）。 */
export function persistEditorSettings(settings: EditorSettings): void {
  if (typeof localStorage === "undefined") return;
  localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
}
