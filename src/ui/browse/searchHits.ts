import type { GrepMatch } from "../../domain/types";

// ファイル内容検索（Ctrl+Shift+F）のヒット整形。純関数だけを置く
// （コンポーネント側に置くと、テストが Monaco まで import してしまい window が必要になる）。

/** 1ファイルにまとめたヒット。 */
export interface GroupedHits {
  path: string;
  hits: GrepMatch[];
}

/**
 * ヒットをファイル単位にまとめる（ファイルの初出順を保つ）。`git grep` はファイルごとに
 * まとまった順で返すが、順序に依存せず安全に畳めるよう Map で束ねる。
 */
export function groupHitsByFile(matches: readonly GrepMatch[]): GroupedHits[] {
  const byPath = new Map<string, GrepMatch[]>();
  for (const m of matches) {
    const list = byPath.get(m.path);
    if (list) list.push(m);
    else byPath.set(m.path, [m]);
  }
  return Array.from(byPath, ([path, hits]) => ({ path, hits }));
}

/**
 * 平坦化したヒット列（↑↓ で1件ずつ動かすため）。並びは画面に出る順
 * （グループ順 → グループ内の行順）と一致する。
 */
export function flattenGroups(groups: readonly GroupedHits[]): GrepMatch[] {
  return groups.flatMap((g) => g.hits);
}

/** ↑↓ で移動できる1行。折りたたまれたファイルは代表1行だけになる。 */
export interface VisibleRow {
  path: string;
  hit: GrepMatch;
  /** このファイルが折りたたまれているか（＝この行はファイルの代表）。 */
  collapsed: boolean;
}

/**
 * 折りたたみ状態を反映した「↑↓ で辿れる行」の列を作る。
 *
 * 折りたたんだファイルは**代表として先頭ヒット1件だけ**を残す。こうすると
 * 「このファイルは違う」と判断したときに ← で畳んで ↓ を押せば、そのファイルの
 * 残りのヒットを飛ばして次のファイルへ進める（ファイル単位の読み飛ばし）。
 * 代表行を消さずに残すのは、畳んだファイル自体を選べないと ← / → で開き直せなくなるため。
 *
 * 依存ゼロの純関数（searchHits.test.ts でテスト）。
 */
export function buildVisibleRows(
  groups: readonly GroupedHits[],
  collapsed: ReadonlySet<string>,
): VisibleRow[] {
  const rows: VisibleRow[] = [];
  for (const g of groups) {
    const isCollapsed = collapsed.has(g.path);
    if (isCollapsed) {
      const head = g.hits[0];
      if (head) rows.push({ path: g.path, hit: head, collapsed: true });
    } else {
      for (const hit of g.hits) rows.push({ path: g.path, hit, collapsed: false });
    }
  }
  return rows;
}

/** ヒット行を「一致部分」と「それ以外」に切り分けた 1 区間。 */
export interface MatchSegment {
  text: string;
  /** この区間が検索に一致した部分か。 */
  hit: boolean;
}

/** 正規表現のメタ文字をエスケープ（固定文字列検索用）。 */
function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * ヒット行を一致部分で分割して、強調表示用の区間列にする。
 *
 * 正規表現モードでは JS の RegExp で近似する（バックエンドは `git grep -E` の
 * POSIX 拡張正規表現なので、凝った書き方だと一致位置が食い違うことがある）。
 * 強調は「読む助け」なので、解釈できなければ強調なしに落として本文は必ず出す。
 * 無効な正規表現・空パターン・長さ 0 の一致でも無限ループしないようにしてある。
 *
 * 依存ゼロの純関数（searchHits.test.ts でテスト）。
 */
export function splitMatchSegments(
  text: string,
  pattern: string,
  opts: { regex: boolean; caseSensitive: boolean },
): MatchSegment[] {
  const plain: MatchSegment[] = [{ text, hit: false }];
  if (text === "" || pattern === "") return plain;

  let re: RegExp;
  try {
    const source = opts.regex ? pattern : escapeRegExp(pattern);
    re = new RegExp(source, opts.caseSensitive ? "g" : "gi");
  } catch {
    // 無効な正規表現（JS で解釈できない書き方）は強調しない。
    return plain;
  }

  const out: MatchSegment[] = [];
  let last = 0;
  for (let m = re.exec(text); m !== null; m = re.exec(text)) {
    // 長さ 0 の一致（例 `a*`）は進まないので、1 文字進めて無限ループを防ぐ。
    if (m[0] === "") {
      re.lastIndex += 1;
      if (re.lastIndex > text.length) break;
      continue;
    }
    if (m.index > last) out.push({ text: text.slice(last, m.index), hit: false });
    out.push({ text: m[0], hit: true });
    last = m.index + m[0].length;
  }
  if (out.length === 0) return plain;
  if (last < text.length) out.push({ text: text.slice(last), hit: false });
  return out;
}

/**
 * 折りたたみをトグルした結果の集合を返す（純粋）。`collapse` を明示すると
 * その向きに固定する（← は畳む / → は開く、で方向を決め打ちしたいため）。
 */
export function toggleCollapsedFile(
  collapsed: ReadonlySet<string>,
  path: string,
  collapse: boolean,
): Set<string> {
  const next = new Set(collapsed);
  if (collapse) next.add(path);
  else next.delete(path);
  return next;
}
