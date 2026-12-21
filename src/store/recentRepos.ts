import { samePath } from "../lib/path";
// 最近開いたリポジトリのパスを localStorage に永続化する軽量ヘルパ。
//
// ⚠️ バックエンドは single-active（open_repo は現在のリポジトリを置き換える）。
//    ここで複数パスを覚えるのはあくまで「素早く開き直す」ための UI 都合であって、
//    複数リポジトリを同時に扱うタブ機能ではない。真のマルチリポジトリは将来の
//    バックエンド変更（複数ハンドル保持）が必要で、ここではやらない。

const STORAGE_KEY = "gitgui.recentRepos";
const MAX_RECENT = 10;

export function getRecentRepos(): string[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((p): p is string => typeof p === "string");
  } catch {
    return [];
  }
}

/** path を最前面に積む（most-recent-first）。重複は除去、上限 MAX_RECENT で切る。
 * 更新後のリストを返す。 */
export function pushRecentRepo(path: string): string[] {
  const trimmed = path.trim();
  if (trimmed.length === 0) return getRecentRepos();

  const existing = getRecentRepos().filter((p) => !samePath(p, trimmed));
  const next = [trimmed, ...existing].slice(0, MAX_RECENT);

  if (typeof localStorage !== "undefined") {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // localStorage が使えない/満杯でも致命ではないので握りつぶす。
    }
  }
  return next;
}

/** path を最近リストから取り除く。起動時の自動復元（recentRepos[0] を openRepo）が
 * 失敗した（フォルダが移動/削除された等）時に、次回また同じ失敗を繰り返さないよう
 * 呼び出す。更新後のリストを返す。 */
export function removeRecentRepo(path: string): string[] {
  const next = getRecentRepos().filter((p) => p !== path);
  if (typeof localStorage !== "undefined") {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // 握りつぶす（pushRecentRepo と同様の方針）。
    }
  }
  return next;
}
