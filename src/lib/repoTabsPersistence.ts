/**
 * 開いているリポジトリタブ（`store.repoTabs`）とアクティブタブを localStorage に
 * 永続化する軽量ヘルパ。uiScale.ts / repoTabsPosition.ts と同じ形（pure /
 * framework-agnostic：React も Zustand も参照しない）。
 *
 * ⚠️ バックエンドは single-active（open_repo は現在のリポジトリを置き換える）。
 *    ここで覚えるのはあくまで「次回起動時にタブ列を復元する」ための UI 状態であって、
 *    複数リポジトリを同時にバックエンドで保持するものではない。
 *
 * すべての読み書きは localStorage が無い/壊れていても絶対に throw しない
 * （recentRepos.ts と同じ堅牢方針）。
 */

import { samePath } from "./path";

const TABS_KEY = "gitgui.repoTabs";
const ACTIVE_KEY = "gitgui.repoTabs.active";
const RESTORE_KEY = "gitgui.restoreTabsOnStartup";

/** 復元フラグの既定値。初回起動（未設定）では前回タブを復元する。 */
const DEFAULT_RESTORE = true;

export interface SavedRepoTabs {
  /** 保存されていたタブのパス列（開いていた順）。 */
  paths: string[];
  /** 保存されていたアクティブタブのパス。無ければ null。 */
  activePath: string | null;
}

/** localStorage から前回のタブ列とアクティブタブを読む。壊れていれば空を返す。 */
export function getSavedRepoTabs(): SavedRepoTabs {
  if (typeof localStorage === "undefined") return { paths: [], activePath: null };
  let paths: string[] = [];
  try {
    const raw = localStorage.getItem(TABS_KEY);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        paths = parsed.filter((p): p is string => typeof p === "string");
      }
    }
  } catch {
    paths = [];
  }

  let activePath: string | null = null;
  try {
    const active = localStorage.getItem(ACTIVE_KEY);
    // アクティブは、実際に残っているタブに含まれる時だけ有効とみなす。
    if (active) activePath = paths.find((path) => samePath(path, active)) ?? null;
  } catch {
    activePath = null;
  }

  return { paths, activePath };
}

/** 保存タブ列のキーが一度でも書かれているか。空配列も「ユーザーが全タブを閉じた」状態として区別する。 */
export function hasSavedRepoTabs(): boolean {
  if (typeof localStorage === "undefined") return false;
  try {
    return localStorage.getItem(TABS_KEY) !== null;
  } catch {
    return false;
  }
}

/**
 * 保存タブ列にアクティブ path を必ず含める（末尾に追加）。重複は足さない。純関数。
 * バックエンドが既にアクティブ repo を持つ復帰時、保存タブ列 + active を UI タブとして
 * 復元するために使う（active が保存列に無くてもタブとして出す）。
 */
export function withActiveTab(paths: string[], active: string | null): string[] {
  const list = paths.filter((p): p is string => typeof p === "string");
  if (active && !list.includes(active)) list.push(active);
  return list;
}

/** 現在のタブ列（と任意でアクティブタブ）を localStorage に保存する。決して throw しない。 */
export function saveRepoTabs(paths: string[], activePath?: string | null): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(TABS_KEY, JSON.stringify(paths));
    if (activePath === undefined) {
      // activePath 未指定なら既存のアクティブは触らない。
    } else if (activePath === null) {
      localStorage.removeItem(ACTIVE_KEY);
    } else {
      localStorage.setItem(ACTIVE_KEY, activePath);
    }
  } catch {
    // localStorage が使えない/満杯でも致命ではないので握りつぶす。
  }
}

/** 「起動時に前回のタブを復元する」フラグを読む（既定 true）。 */
export function getRestoreTabsOnStartup(): boolean {
  if (typeof localStorage === "undefined") return DEFAULT_RESTORE;
  try {
    const raw = localStorage.getItem(RESTORE_KEY);
    if (raw === null) return DEFAULT_RESTORE;
    return raw === "true";
  } catch {
    return DEFAULT_RESTORE;
  }
}

/** 復元フラグを保存する。設定値をそのまま返す（他のヘルパと同じ形）。 */
export function setRestoreTabsOnStartup(value: boolean): boolean {
  if (typeof localStorage !== "undefined") {
    try {
      localStorage.setItem(RESTORE_KEY, value ? "true" : "false");
    } catch {
      // 握りつぶす。
    }
  }
  return value;
}
