import { useEffect, useState } from "react";

/** タイトルバーに表示するワークスペース操作。既定ではすべて非表示。 */
export interface TitleBarShortcutPreferences {
  fileSearch: boolean;
  fullTextSearch: boolean;
  branchDiff: boolean;
  terminal: boolean;
}

export type TitleBarShortcutKey = keyof TitleBarShortcutPreferences;

export const DEFAULT_TITLE_BAR_SHORTCUTS: TitleBarShortcutPreferences = {
  fileSearch: false,
  fullTextSearch: false,
  branchDiff: false,
  terminal: false,
};

export const TITLE_BAR_SHORTCUTS_STORAGE_KEY = "gitgui.titleBarShortcuts";
const CHANGE_EVENT = "gitgui:title-bar-shortcuts-changed";

function sanitize(value: unknown): TitleBarShortcutPreferences {
  if (!value || typeof value !== "object") return { ...DEFAULT_TITLE_BAR_SHORTCUTS };
  const record = value as Partial<Record<TitleBarShortcutKey, unknown>>;
  return {
    fileSearch: record.fileSearch === true,
    fullTextSearch: record.fullTextSearch === true,
    branchDiff: record.branchDiff === true,
    terminal: record.terminal === true,
  };
}

export function getStoredTitleBarShortcuts(): TitleBarShortcutPreferences {
  if (typeof localStorage === "undefined") return { ...DEFAULT_TITLE_BAR_SHORTCUTS };
  try {
    const raw = localStorage.getItem(TITLE_BAR_SHORTCUTS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_TITLE_BAR_SHORTCUTS };
    return sanitize(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_TITLE_BAR_SHORTCUTS };
  }
}

export function persistTitleBarShortcuts(
  value: Partial<TitleBarShortcutPreferences>,
): TitleBarShortcutPreferences {
  const next = sanitize({ ...getStoredTitleBarShortcuts(), ...value });
  if (typeof localStorage !== "undefined") {
    try {
      localStorage.setItem(TITLE_BAR_SHORTCUTS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      /* localStorage may be unavailable in private or restricted WebViews. */
    }
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent<TitleBarShortcutPreferences>(CHANGE_EVENT, { detail: next }));
  }
  return next;
}

export function setTitleBarShortcut(
  key: TitleBarShortcutKey,
  enabled: boolean,
): TitleBarShortcutPreferences {
  return persistTitleBarShortcuts({ [key]: enabled });
}

/** 設定モーダルとタイトルバー間で表示設定を同期する React フック。 */
export function useTitleBarShortcuts(): TitleBarShortcutPreferences {
  const [preferences, setPreferences] = useState(() => getStoredTitleBarShortcuts());

  useEffect(() => {
    const onChange = (event: Event) => {
      const detail = (event as CustomEvent<TitleBarShortcutPreferences>).detail;
      setPreferences(detail ? sanitize(detail) : getStoredTitleBarShortcuts());
    };
    window.addEventListener(CHANGE_EVENT, onChange);
    return () => window.removeEventListener(CHANGE_EVENT, onChange);
  }, []);

  return preferences;
}
