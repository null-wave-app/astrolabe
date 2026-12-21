/**
 * 「プログラムで開く」で使う登録済みアプリ一覧を localStorage に永続化する軽量ヘルパ
 * (terminologyPrefs.ts / tabGroups.ts と同じ形。pure / framework-agnostic)。
 *
 * ファイル行の右クリック「プログラムで開く」に、ここへ登録したアプリを名前付きで並べる。
 * 各エントリは表示名 (name) と実行ファイルの絶対パス (path)。バックエンドの
 * open_path_with(path, app) の第 2 引数にこの path をそのまま渡す。
 */

export interface OpenWithApp {
  /** 右クリックメニューに出す表示名。 */
  name: string;
  /** 実行ファイル(exe 等)の絶対パス。 */
  path: string;
}

const KEY = "gitgui.openWithApps";
const ASSOCIATIONS_KEY = "gitgui.openWithAppByExtension";
const CHANGE_EVENT = "gitgui:open-with-changed";

export function subscribeOpenWithApps(listener: () => void): () => void {
  const onStorage = (event: StorageEvent) => {
    if (event.key === KEY || event.key === ASSOCIATIONS_KEY || event.key === null) listener();
  };
  window.addEventListener(CHANGE_EVENT, listener);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(CHANGE_EVENT, listener);
    window.removeEventListener("storage", onStorage);
  };
}

function notifyChange(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(CHANGE_EVENT));
}
/** Stable association key for filenames that do not have an extension. */
export const NO_EXTENSION_OPEN_WITH_APP_KEY = "__no_extension__";

/** localStorage から登録済みアプリ一覧を読む。壊れた値・非対応環境では空配列。 */
export function getOpenWithApps(): OpenWithApp[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: OpenWithApp[] = [];
    for (const item of parsed) {
      if (
        item &&
        typeof item === "object" &&
        typeof (item as OpenWithApp).name === "string" &&
        typeof (item as OpenWithApp).path === "string"
      ) {
        const name = (item as OpenWithApp).name.trim();
        const path = (item as OpenWithApp).path.trim();
        if (name.length > 0 && path.length > 0) out.push({ name, path });
      }
    }
    return out;
  } catch {
    return [];
  }
}

/** 一覧をまるごと保存する（add/remove の内部実装用）。保存後の配列を返す。 */
export function setOpenWithApps(apps: OpenWithApp[]): OpenWithApp[] {
  if (typeof localStorage !== "undefined") {
    localStorage.setItem(KEY, JSON.stringify(apps));
    notifyChange();
  }
  return apps;
}

/**
 * 1 件追加する。name/path を trim し、空なら何もしない。同じ path が既にあれば
 * 表示名だけ更新（重複登録を避ける）。追加/更新後の一覧を返す。
 */
export function addOpenWithApp(name: string, path: string): OpenWithApp[] {
  const n = name.trim();
  const p = path.trim();
  if (n.length === 0 || p.length === 0) return getOpenWithApps();
  const apps = getOpenWithApps();
  const idx = apps.findIndex((a) => a.path === p);
  if (idx >= 0) {
    apps[idx] = { name: n, path: p };
  } else {
    apps.push({ name: n, path: p });
  }
  return setOpenWithApps(apps);
}

/** 指定 path のエントリを削除する。削除後の一覧を返す。 */
export function removeOpenWithApp(path: string): OpenWithApp[] {
  const apps = getOpenWithApps().filter((a) => a.path !== path);
  const associations = getOpenWithAppAssociations();
  const remainingAssociations = Object.fromEntries(
    Object.entries(associations).filter(([, appPath]) => appPath !== path),
  );
  setOpenWithAppAssociations(remainingAssociations);
  return setOpenWithApps(apps);
}

/**
 * Returns the stable extension key used for an external viewer association.
 * Keys are lower-case and do not include the dot; extensionless files share a
 * dedicated key. A leading dot alone (for example `.env`) is extensionless.
 */
export function getOpenWithAppExtensionKey(filePath: string): string {
  const name = filePath.split(/[/\\]/).pop() ?? "";
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1) return NO_EXTENSION_OPEN_WITH_APP_KEY;
  return name.slice(dot + 1).toLocaleLowerCase();
}

function getOpenWithAppAssociations(): Record<string, string> {
  if (typeof localStorage === "undefined") return {};
  try {
    const raw = localStorage.getItem(ASSOCIATIONS_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};

    return Object.fromEntries(
      Object.entries(parsed).filter(
        ([key, appPath]) => key.length > 0 && typeof appPath === "string" && appPath.length > 0,
      ),
    );
  } catch {
    return {};
  }
}

function setOpenWithAppAssociations(associations: Record<string, string>): void {
  if (typeof localStorage !== "undefined") {
    localStorage.setItem(ASSOCIATIONS_KEY, JSON.stringify(associations));
    notifyChange();
  }
}

/**
 * Associates a registered external viewer with this file's extension.
 * The common app list remains the source of truth, so unknown paths are not
 * saved as associations.
 */
export function setOpenWithAppForFile(filePath: string, appPath: string): OpenWithApp | null {
  const app = getOpenWithApps().find((candidate) => candidate.path === appPath);
  if (!app) return null;

  const associations = getOpenWithAppAssociations();
  associations[getOpenWithAppExtensionKey(filePath)] = app.path;
  setOpenWithAppAssociations(associations);
  return app;
}

/**
 * Returns the registered viewer associated with this file's extension.
 * Associations to an app removed from the common list are deliberately
 * ignored, preserving backwards-compatible app-list behaviour.
 */
export function getOpenWithAppForFile(filePath: string): OpenWithApp | null {
  const appPath = getOpenWithAppAssociations()[getOpenWithAppExtensionKey(filePath)];
  return appPath ? getOpenWithApps().find((app) => app.path === appPath) ?? null : null;
}
