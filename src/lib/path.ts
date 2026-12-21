// パス表示・組み立て用の小さな純粋ヘルパ。Windows(`\`)/POSIX(`/`) どちらの区切りでも動く。

/**
 * パスの最後のセグメント（ファイル/フォルダ名）を返す。
 * 描画中の多数の箇所で使うため、undefined/null/非文字列でも throw しない
 * （壊れた/stale な永続データが混じっても "Cannot read properties of undefined (reading 'split')"
 * で画面全体を落とさないための防御）。
 */
export function basename(path: string | null | undefined): string {
  if (typeof path !== "string") return "";
  const parts = path.split(/[/\\]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

/** 親フォルダ + 子名を、親フォルダが使っている区切り文字に合わせて連結する。 */
export function joinPath(parent: string, name: string): string {
  const sep = parent.includes("\\") && !parent.includes("/") ? "\\" : "/";
  const trimmedParent = parent.replace(/[/\\]+$/, "");
  const trimmedName = name.replace(/^[/\\]+/, "");
  return `${trimmedParent}${sep}${trimmedName}`;
}

/**
 * 同一パス判定用の正規化キー。区切りを `/` に揃え、末尾スラッシュを落とし、
 * Windows は大小を区別しないため小文字化する（バックエンドの
 * `normalize_path_for_compare` と同じ方針。canonicalize は行わないので
 * シンボリックリンクや短縮名までは吸収しない）。
 *
 * `git worktree list --porcelain` は `/` 区切りで返すのに対し、開いているタブの
 * パスは `\` 区切りで持っていることがあり、素の文字列比較だと同じ場所を
 * 別物と誤判定してタブが二重に増える。
 */
export function pathKey(path: string | null | undefined, caseInsensitive = isWindowsPlatform()): string {
  if (typeof path !== "string") return "";
  const unified = path.replace(/\\/g, "/").replace(/\/+$/, "");
  return caseInsensitive ? unified.toLowerCase() : unified;
}

/** Windows normally uses a case-insensitive filesystem. Do not lower-case paths
 * on macOS/Linux because case-sensitive volumes are valid there. */
export function isWindowsPlatform(platform = currentPlatform()): boolean {
  return /win/i.test(platform);
}

function currentPlatform(): string {
  if (typeof navigator === "undefined") return "";
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  return nav.userAgentData?.platform || navigator.platform || navigator.userAgent || "";
}

/** 2 つのパスが同じ場所を指すか（`pathKey` 基準）。どちらかが空なら false。 */
export function samePath(a: string | null | undefined, b: string | null | undefined): boolean {
  const ka = pathKey(a);
  const kb = pathKey(b);
  return ka !== "" && ka === kb;
}

/** clone URL からリポジトリ名を推測する（末尾セグメントの `.git` を除去）。 */
export function repoNameFromUrl(url: string): string {
  const trimmed = url.trim().replace(/[/\\]+$/, "");
  if (trimmed.length === 0) return "";
  const last = basename(trimmed);
  return last.replace(/\.git$/i, "");
}
