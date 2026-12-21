/**
 * 「ブラウザで開く」用のホストマッピング（remote ホスト → web ベース URL）を
 * localStorage に永続化する軽量ヘルパ + URL 解析/組み立ての純関数。
 *
 * 社内 Git サーバでは ssh remote（`git@host:group/repo.git`）のホストが素直に
 * https の web URL へ対応しないことがある（scheme が http だったり、ホスト名と
 * web のドメインが違ったり）。そこで「このホストの web はこのベース URL」という
 * 対応表をユーザーごとに持たせ、remote の path 部分を足して repo ページを開く。
 *
 * ⚠ このファイルは pure（フレームワーク非依存）。terminologyPrefs.ts / openWithApps.ts と
 *   同じ形。localStorage が無い環境（テスト/SSR）でも壊れないようガードする。
 */

export interface HostMapping {
  /** remote のホスト名（例: `git.example.com`）。scheme・ポート・資格情報は含めない。 */
  host: string;
  /** web ページのベース URL（scheme 込み。例: `https://git.example.com` / `http://host:8080`）。 */
  webBaseUrl: string;
  /** Explicit user choice. Old automatically detected HTTP entries lack this flag. */
  explicitHttp?: true;
}

const KEY = "gitgui.hostMappings";

/** 末尾スラッシュ・末尾 .git を落として remote path 部分を正規化する。 */
function cleanRepoPath(p: string): string {
  return p
    .replace(/^\/+/, "")
    .replace(/\/+$/, "")
    .replace(/\.git$/i, "");
}

/**
 * remote URL からホスト名と repo path（例: `group/repo` や `group/sub/repo`）を取り出す。
 * - scp 形式 `git@host:group/repo.git` → `{ host, repoPath: "group/repo" }`
 * - `ssh://git@host:2222/group/repo.git` → ポート・ユーザを落として `{ host, repoPath }`
 * - `https://host/group/repo.git` → 埋め込み資格情報・.git を落として `{ host, repoPath }`
 * 解析不能（空・path 無し等）は null。
 */
export function parseRemoteHost(
  remoteUrl: string | null | undefined,
): { host: string; repoPath: string } | null {
  if (typeof remoteUrl !== "string") return null;
  const s = remoteUrl.trim();
  if (!s || /^[a-z]:[\\/]/i.test(s) || s.includes("\\") || /[\r\n]/.test(s)) return null;

  // scheme:// を持たない = scp 形式（git@host:group/repo）とみなす。
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) {
    const m = s.match(/^(?:[^@/]+@)?([^:/]+):(.+)$/);
    if (!m) return null;
    const host = m[1];
    if (!/^[a-z0-9_.-]+$/i.test(host)) return null;
    const repoPath = cleanRepoPath(m[2]);
    if (!host || !repoPath) return null;
    return { host, repoPath };
  }

  // scheme:// 形式（ssh / git / http / https）は URL としてパースして host/path を取り出す。
  try {
    const u = new URL(s);
    if (!["ssh:", "git:", "https:", "http:"].includes(u.protocol)) return null;
    const host = u.hostname; // ポート・資格情報は落とす
    const repoPath = cleanRepoPath(u.pathname);
    if (!host || !repoPath) return null;
    return { host, repoPath };
  } catch {
    return null;
  }
}

/**
 * web ベース URL と repo path を結合して repo ページの URL を作る。
 * ベース側の末尾スラッシュ、path 側の先頭/末尾スラッシュ・末尾 .git を吸収する。
 */
export function buildWebUrl(webBaseUrl: string, repoPath: string): string {
  const base = webBaseUrl.trim().replace(/\/+$/, "");
  const path = cleanRepoPath(repoPath);
  return path ? `${base}/${path}` : base;
}

/** localStorage からマッピング一覧を読む。壊れた値・非対応環境では空配列。 */
export function getHostMappings(): HostMapping[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: HostMapping[] = [];
    for (const item of parsed) {
      if (
        item &&
        typeof item === "object" &&
        typeof (item as HostMapping).host === "string" &&
        typeof (item as HostMapping).webBaseUrl === "string"
      ) {
        const host = (item as HostMapping).host.trim();
        const webBaseUrl = (item as HostMapping).webBaseUrl.trim().replace(/\/+$/, "");
        if (host.length > 0 && webBaseUrl.length > 0) out.push({ host, webBaseUrl, ...(item.explicitHttp === true ? { explicitHttp: true } : {}) });
      }
    }
    return out;
  } catch {
    return [];
  }
}

/** 一覧をまるごと保存する（add/remove の内部実装用）。保存後の配列を返す。 */
export function setHostMappings(mappings: HostMapping[]): HostMapping[] {
  if (typeof localStorage !== "undefined") {
    localStorage.setItem(KEY, JSON.stringify(mappings));
  }
  return mappings;
}

/**
 * 1 件追加する。host / webBaseUrl を trim（webBaseUrl は末尾スラッシュも除去）し、
 * 空なら何もしない。同じ host が既にあれば webBaseUrl だけ更新（1 ホスト 1 対応）。
 * 追加/更新後の一覧を返す。
 */
export function addHostMapping({ host, webBaseUrl }: HostMapping, automatic = false): HostMapping[] {
  const h = host.trim();
  const b = webBaseUrl.trim().replace(/\/+$/, "");
  if (h.length === 0 || b.length === 0) return getHostMappings();
  const entry: HostMapping = { host: h, webBaseUrl: b };
  if (!automatic && /^http:\/\//i.test(b)) entry.explicitHttp = true;
  const mappings = getHostMappings();
  const idx = mappings.findIndex((m) => m.host === h);
  if (idx >= 0) {
    mappings[idx] = entry;
  } else {
    mappings.push(entry);
  }
  return setHostMappings(mappings);
}

/** 指定 host のマッピングを削除する。削除後の一覧を返す。 */
export function removeHostMapping(host: string): HostMapping[] {
  const mappings = getHostMappings().filter((m) => m.host !== host);
  return setHostMappings(mappings);
}

/** 指定 host のマッピングを引く。無ければ null。 */
export function lookupHostMapping(host: string): HostMapping | null {
  return getHostMappings().find((m) => m.host === host) ?? null;
}
