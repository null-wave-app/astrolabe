/**
 * 閲覧モード（Browse / View mode）で使う純粋なパス/検索ヘルパ。Monaco・Tauri 非依存で
 * 単体テストできる。Explorer ツリーの相対パス結合と、Ctrl+P クイックオープンの
 * fuzzy（部分列）絞り込みをここに集約する。
 */

/**
 * Explorer ツリーの相対パスを結合する。ディレクトリ相対パス（"" はルート）に子要素名を
 * 足して、常に "/" 区切りの相対パスにする。dir が空ならそのまま name を返す。
 */
export function joinRelPath(dir: string, name: string): string {
  if (dir === "") return name;
  // dir 末尾の余分な "/" は落として二重区切りを避ける。
  const base = dir.endsWith("/") ? dir.slice(0, -1) : dir;
  return `${base}/${name}`;
}

/** 相対パスの末尾セグメント（ファイル名/フォルダ名）。区切りは "/" と "\\" 両対応。 */
export function baseNameOf(path: string): string {
  const seg = path.split(/[\\/]/).filter((s) => s.length > 0).pop();
  return seg ?? path;
}

/** クイックオープンの 1 マッチ結果。positions は path 内のマッチ文字インデックス（強調表示用）。 */
export interface QuickOpenMatch {
  path: string;
  score: number;
  positions: number[];
}

/**
 * query（クエリ）を target（対象文字列、通常は小文字化済みパス）に対して部分列マッチさせ、
 * マッチした各クエリ文字の位置とスコアを返す。マッチしなければ null。
 *
 * スコアリング（大きいほど良い）:
 *  - 連続してマッチした文字は加点（連続ボーナス）。
 *  - 単語境界（"/"・"_"・"-"・"." の直後、または先頭）でのマッチは加点。
 *  - マッチ開始が遅いほど僅かに減点（前方一致を優先）。
 * これにより「basename 前方一致」や「区切り直後の頭文字列」が上位に来やすくなる。
 */
export function fuzzyScore(query: string, target: string): { score: number; positions: number[] } | null {
  if (query === "") return { score: 0, positions: [] };
  const positions: number[] = [];
  let score = 0;
  let qi = 0;
  let prevMatch = -2; // 直前にマッチした target index（連続判定用）
  const isBoundary = (i: number): boolean => {
    if (i === 0) return true;
    const prev = target[i - 1];
    return prev === "/" || prev === "\\" || prev === "_" || prev === "-" || prev === ".";
  };

  for (let ti = 0; ti < target.length && qi < query.length; ti++) {
    if (target[ti] === query[qi]) {
      positions.push(ti);
      let charScore = 1;
      if (ti === prevMatch + 1) charScore += 3; // 連続マッチ
      if (isBoundary(ti)) charScore += 2; // 単語境界
      score += charScore;
      prevMatch = ti;
      qi++;
    }
  }

  if (qi < query.length) return null; // 全クエリ文字を消費できなかった＝不一致
  // 開始が遅いほど僅かに減点（前方一致優先）。マッチ長で正規化。
  score -= positions[0] * 0.05;
  return { score, positions };
}

/** filterQuickOpen のオプション。query に加えて包含/除外・正規表現を扱う。 */
export interface QuickOpenOptions {
  /** 検索クエリ。regex=false なら fuzzy、regex=true なら正規表現（どちらも case-insensitive）。 */
  query: string;
  /** 非 regex: 空白/カンマ区切りの全語をパスに含む。regex: 1 本の正規表現。 */
  include?: string;
  /**
   * 除外クエリ。
   *  - regex=false: 空白/カンマ区切りの部分文字列リスト。いずれかを含むパスを落とす。
   *  - regex=true: 1 本の正規表現。マッチしたパスを落とす。
   * いずれも case-insensitive。空なら除外なし。
   */
  exclude?: string;
  /** true なら query/exclude を正規表現として扱う。 */
  regex?: boolean;
}

/**
 * filterQuickOpen の結果。matches に加え、regex モードで正規表現が不正だったかのフラグを返す
 * （UI が「無効な正規表現」を出すため）。invalidQueryRegex のときは matches は空になる。
 */
export interface QuickOpenResult {
  matches: QuickOpenMatch[];
  /** regex モードで query の正規表現が不正だった（→ matches は空 = 何も出さない）。 */
  invalidQueryRegex: boolean;
  /** regex モードで include が不正だった（包含条件は無視して続行）。 */
  invalidIncludeRegex: boolean;
  /** regex モードで exclude の正規表現が不正だった（→ 除外は無視して続行）。 */
  invalidExcludeRegex: boolean;
}

/** フィルター文字列を case-insensitive な部分文字列リストへ（空白/カンマ区切り）。 */
function parseFilterTerms(value: string): string[] {
  return value
    .split(/[\s,]+/)
    .map((t) => t.trim().toLowerCase())
    .filter((t) => t.length > 0);
}

/** 例外を投げずに case-insensitive な RegExp を作る。空文字/不正なら null。 */
function safeRegExp(source: string): RegExp | null {
  if (source.trim() === "") return null;
  try {
    return new RegExp(source, "i");
  } catch {
    return null;
  }
}

/**
 * ファイルパス一覧を絞り込む。
 *
 * regex=false（既定）:
 *  - query は空白除去・小文字化してから各パスの小文字表現に fuzzy（部分列）マッチ。
 *    空クエリは元順のまま全件（先頭 limit 件）。マッチはスコア降順に並べる。
 *  - exclude は部分文字列リスト（空白/カンマ区切り）。いずれかを含むパスを落とす。
 *
 * regex=true:
 *  - query を case-insensitive な正規表現としてパスにマッチさせる。空クエリは全件。
 *    不正な正規表現でも **例外を投げず**、invalidQueryRegex=true・matches=[]（何も出さない）で返す。
 *  - exclude も case-insensitive 正規表現。マッチしたパスを落とす。不正なら invalidExcludeRegex=true
 *    とし、除外は無視して続行する（除外の打ち間違いで全部消えないように）。
 *  - regex モードは元の並び順を保つ（fuzzy スコアなし、score=0）。
 *
 * limit 未指定なら 200 件で頭打ち。
 */
export function filterQuickOpen(
  files: string[],
  opts: QuickOpenOptions,
  limit = 200,
): QuickOpenResult {
  const includeRaw = opts.include ?? "";
  const excludeRaw = opts.exclude ?? "";

  if (opts.regex) {
    const queryRe = opts.query.trim() === "" ? null : safeRegExp(opts.query);
    const invalidQueryRegex = opts.query.trim() !== "" && queryRe === null;
    if (invalidQueryRegex) {
      // 不正なクエリ正規表現: 何も出さない（UI 側で「無効な正規表現」を表示）。
      return {
        matches: [],
        invalidQueryRegex: true,
        invalidIncludeRegex: false,
        invalidExcludeRegex: false,
      };
    }
    const includeRe = includeRaw.trim() === "" ? null : safeRegExp(includeRaw);
    const invalidIncludeRegex = includeRaw.trim() !== "" && includeRe === null;
    const excludeRe = excludeRaw.trim() === "" ? null : safeRegExp(excludeRaw);
    const invalidExcludeRegex = excludeRaw.trim() !== "" && excludeRe === null;

    const matches: QuickOpenMatch[] = [];
    for (const path of files) {
      if (queryRe && !queryRe.test(path)) continue;
      if (includeRe && !includeRe.test(path)) continue;
      if (excludeRe && excludeRe.test(path)) continue;
      matches.push({ path, score: 0, positions: [] });
      if (matches.length >= limit) break;
    }
    return { matches, invalidQueryRegex: false, invalidIncludeRegex, invalidExcludeRegex };
  }

  // ── 非 regex（複数語 fuzzy AND + 包含 AND + 除外 OR）──
  const includeTerms = parseFilterTerms(includeRaw);
  const excludeTerms = parseFilterTerms(excludeRaw);
  const included = (path: string): boolean => {
    if (includeTerms.length === 0) return true;
    const lower = path.toLowerCase();
    return includeTerms.every((term) => lower.includes(term));
  };
  const excluded = (path: string): boolean => {
    if (excludeTerms.length === 0) return false;
    const lower = path.toLowerCase();
    return excludeTerms.some((term) => lower.includes(term));
  };

  const queryTerms = opts.query
    .trim()
    .split(/\s+/)
    .map((term) => term.toLowerCase())
    .filter((term) => term.length > 0);
  if (queryTerms.length === 0) {
    const matches = files
      .filter((path) => included(path) && !excluded(path))
      .slice(0, limit)
      .map((path) => ({ path, score: 0, positions: [] }));
    return {
      matches,
      invalidQueryRegex: false,
      invalidIncludeRegex: false,
      invalidExcludeRegex: false,
    };
  }

  // The tier is deliberately separate from fuzzyScore: a path can have a
  // strong fuzzy score because its directories contain the query, while the
  // user is usually looking for the file name itself.
  const matches: Array<QuickOpenMatch & { tier: number }> = [];
  for (const path of files) {
    if (!included(path)) continue;
    if (excluded(path)) continue;
    const termMatches = queryTerms.map((term) => fuzzyScore(term, path.toLowerCase()));
    if (termMatches.every((match) => match !== null)) {
      // basename にマッチが集中している場合の加点（VS Code 風にファイル名検索を優先）。
      const slash = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
      const baseStart = slash + 1;
      const baseLower = baseNameOf(path).toLowerCase();
      let score = 0;
      const positions = new Set<number>();
      let allMatchesInBase = true;
      for (const match of termMatches) {
        if (!match) continue;
        score += match.score;
        match.positions.forEach((position) => positions.add(position));
        if (match.positions.every((position) => position >= baseStart)) {
          score += 5;
        } else {
          allMatchesInBase = false;
        }
      }
      const allTermsInBase = queryTerms.every((term) => baseLower.includes(term));
      const exactBaseName = queryTerms.length === 1 && baseLower === queryTerms[0];
      const tier = exactBaseName ? 3 : allTermsInBase ? 2 : allMatchesInBase ? 1 : 0;
      matches.push({
        path,
        score,
        positions: [...positions].sort((a, b) => a - b),
        tier,
      });
    }
  }

  matches.sort(
    (a, b) =>
      b.tier - a.tier ||
      b.score - a.score ||
      a.path.length - b.path.length ||
      a.path.localeCompare(b.path),
  );
  return {
    matches: matches.slice(0, limit),
    invalidQueryRegex: false,
    invalidIncludeRegex: false,
    invalidExcludeRegex: false,
  };
}

/** `newPath` を持つ任意の行を大小無視の連続部分一致（複数語 AND）で絞り込む。 */
export function filterPathItems<T extends { newPath: string }>(
  items: readonly T[],
  query: string,
): T[] {
  const q = query.trim();
  if (!q) return [...items];
  const terms = q
    .toLowerCase()
    .split(/\s+/)
    .filter((term) => term.length > 0);
  return items.filter((item) => {
    const path = item.newPath.toLowerCase();
    return terms.every((term) => path.includes(term));
  });
}

/**
 * Explorer ツリーの除外判定。空白/カンマ区切りの部分一致（大小無視）で、
 * どれかに当たれば除外。空指定なら除外なし。
 *
 * 検索パレットのパス除外と同じ書き方に揃えてある（覚えることを増やさない）。
 * 依存ゼロの純関数。
 */
export function isExcludedPath(relPath: string, exclude: string): boolean {
  const terms = exclude
    .split(/[\s,]+/)
    .map((t) => t.trim().toLowerCase())
    .filter((t) => t.length > 0);
  if (terms.length === 0) return false;
  const target = relPath.toLowerCase();
  return terms.some((t) => target.includes(t));
}

/**
 * Explorer ツリーの包含判定。空白/カンマ区切りの全語をパスに含めば表示する。
 * 空指定は全件を表示する。
 */
export function isIncludedPath(relPath: string, include: string): boolean {
  const terms = include
    .split(/[\s,]+/)
    .map((term) => term.trim().toLowerCase())
    .filter((term) => term.length > 0);
  if (terms.length === 0) return true;
  const target = relPath.toLowerCase();
  return terms.every((term) => target.includes(term));
}
