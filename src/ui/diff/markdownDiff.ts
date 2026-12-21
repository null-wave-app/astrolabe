// Markdown プレビュー差分の純関数群。React/JSX に依存しないので単体テストしやすい。
// MarkdownDiffView.tsx がこれらを使って JSX を組み立てる（HTML 文字列を生成しない＝
// dangerouslySetInnerHTML を使わないので、本文中の生 HTML はテキストとしてエスケープ表示される）。

/** ブロック（段落/見出し/リスト/コードブロック等）1 個の差分ステータス。 */
export type BlockStatus = "same" | "added" | "removed" | "modified";

export interface BlockDiffEntry {
  status: BlockStatus;
  /** removed/modified/same で有効 */
  oldBlock?: string;
  /** added/modified/same で有効 */
  newBlock?: string;
}

/**
 * Markdown テキストをブロック単位に分割する純関数。
 * - フェンス付きコードブロック(```/~~~)は内部に空行があっても 1 ブロックとして扱う。
 * - 見出し(# ...) / 水平線(---, ***, ___) は単独ブロック。
 * - それ以外の連続する非空行（段落・リスト・blockquote）は空行が来るまで 1 ブロックにまとめる
 *   （リスト項目間は空行が無いのが通常の Markdown なので、これで 1 リスト=1 ブロックになる）。
 */
export function splitMarkdownBlocks(text: string): string[] {
  const lines = text.split(/\r\n|\r|\n/);
  const blocks: string[] = [];
  let current: string[] = [];
  const flush = () => {
    if (current.length > 0) {
      blocks.push(current.join("\n"));
      current = [];
    }
  };

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];

    if (line.trim() === "") {
      flush();
      i++;
      continue;
    }

    const fenceMatch = /^\s*(```|~~~)/.exec(line);
    if (fenceMatch) {
      flush();
      const fence = fenceMatch[1];
      const codeLines = [line];
      i++;
      while (i < lines.length && !lines[i].trimStart().startsWith(fence)) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) {
        codeLines.push(lines[i]); // 閉じフェンス
        i++;
      }
      blocks.push(codeLines.join("\n"));
      continue;
    }

    if (/^#{1,6}\s/.test(line) || /^(-{3,}|\*{3,}|_{3,})\s*$/.test(line.trim())) {
      flush();
      blocks.push(line);
      i++;
      continue;
    }

    current.push(line);
    i++;
  }
  flush();
  return blocks;
}

/**
 * 旧/新の Markdown 全文からブロック単位の差分列を作る純関数。
 * spreadsheetDiff.ts の alignRows と同じ LCS アンカー方式（完全一致ブロックをアンカーにし、
 * アンカー間のギャップは位置で対応付け）。ギャップ内で対応付いた対（同数量ペア）は、内容が
 * 一致すれば same、違えば modified。ギャップに残った側は removed(旧のみ)/added(新のみ)。
 * 片方が空文字（追加/削除ファイル）なら、存在する側の全ブロックが added/removed になる。
 */
export function diffMarkdownBlocks(oldText: string, newText: string): BlockDiffEntry[] {
  const oldBlocks = splitMarkdownBlocks(oldText);
  const newBlocks = splitMarkdownBlocks(newText);
  const m = oldBlocks.length;
  const n = newBlocks.length;

  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] =
        oldBlocks[i] === newBlocks[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  const matches: { oi: number; nj: number }[] = [];
  let ai = 0;
  let aj = 0;
  while (ai < m && aj < n) {
    if (oldBlocks[ai] === newBlocks[aj]) {
      matches.push({ oi: ai, nj: aj });
      ai++;
      aj++;
    } else if (dp[ai + 1][aj] >= dp[ai][aj + 1]) {
      ai++;
    } else {
      aj++;
    }
  }

  const out: BlockDiffEntry[] = [];
  let oi = 0;
  let nj = 0;
  const emitGap = (oEnd: number, nEnd: number) => {
    const oCount = oEnd - oi;
    const nCount = nEnd - nj;
    const pairs = Math.min(oCount, nCount);
    for (let k = 0; k < pairs; k++) {
      const ob = oldBlocks[oi + k];
      const nb = newBlocks[nj + k];
      out.push(
        ob === nb
          ? { status: "same", oldBlock: ob, newBlock: nb }
          : { status: "modified", oldBlock: ob, newBlock: nb },
      );
    }
    for (let k = pairs; k < oCount; k++) out.push({ status: "removed", oldBlock: oldBlocks[oi + k] });
    for (let k = pairs; k < nCount; k++) out.push({ status: "added", newBlock: newBlocks[nj + k] });
    oi = oEnd;
    nj = nEnd;
  };

  for (const mt of matches) {
    emitGap(mt.oi, mt.nj);
    out.push({ status: "same", oldBlock: oldBlocks[mt.oi], newBlock: newBlocks[mt.nj] });
    oi = mt.oi + 1;
    nj = mt.nj + 1;
  }
  emitGap(m, n);

  return out;
}

// ── 安全な最小 Markdown パーサ ─────────────────────────────
// 生 HTML は解釈しない（すべてテキストトークンとして扱われ、React が自動エスケープする）。
// dangerouslySetInnerHTML は一切使わない設計。

export type InlineSegment =
  | { type: "text"; text: string }
  | { type: "bold"; text: string }
  | { type: "italic"; text: string }
  | { type: "code"; text: string }
  | { type: "link"; text: string; href: string };

/**
 * 1 行分のインライン Markdown（**bold**, *italic* / _italic_, `code`, [text](href)）を
 * 左から順に走査してトークン化する純関数。ネストした強調は解析せず中身は生テキストとして
 * 扱う（安全側・実装を小さく保つため）。閉じ側が見つからない記法はそのまま地の文として残す。
 */
export function parseInline(text: string): InlineSegment[] {
  const segments: InlineSegment[] = [];
  let buf = "";
  const flushText = () => {
    if (buf) {
      segments.push({ type: "text", text: buf });
      buf = "";
    }
  };

  let i = 0;
  while (i < text.length) {
    const ch = text[i];

    if (ch === "`") {
      const end = text.indexOf("`", i + 1);
      if (end !== -1) {
        flushText();
        segments.push({ type: "code", text: text.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    }

    if (ch === "[") {
      const closeBracket = text.indexOf("]", i + 1);
      if (closeBracket !== -1 && text[closeBracket + 1] === "(") {
        const closeParen = text.indexOf(")", closeBracket + 2);
        if (closeParen !== -1) {
          flushText();
          segments.push({
            type: "link",
            text: text.slice(i + 1, closeBracket),
            href: text.slice(closeBracket + 2, closeParen),
          });
          i = closeParen + 1;
          continue;
        }
      }
    }

    if ((ch === "*" && text[i + 1] === "*") || (ch === "_" && text[i + 1] === "_")) {
      const marker = text.slice(i, i + 2);
      const end = text.indexOf(marker, i + 2);
      if (end !== -1 && end > i + 2) {
        flushText();
        segments.push({ type: "bold", text: text.slice(i + 2, end) });
        i = end + 2;
        continue;
      }
    }

    if (ch === "*" || ch === "_") {
      const end = text.indexOf(ch, i + 1);
      if (end !== -1 && end > i + 1) {
        flushText();
        segments.push({ type: "italic", text: text.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    }

    buf += ch;
    i++;
  }
  flushText();
  return segments;
}

export type MdBlockNode =
  | { kind: "heading"; level: number; text: string }
  | { kind: "hr" }
  | { kind: "code"; lang: string | null; code: string }
  | {
      kind: "table";
      headers: string[];
      alignments: TableAlignment[];
      rows: string[][];
    }
  | { kind: "blockquote"; lines: string[] }
  | { kind: "ul"; items: string[] }
  | { kind: "ol"; items: string[] }
  | { kind: "paragraph"; text: string };

export type TableAlignment = "left" | "center" | "right" | null;

/** Split one GFM table row while honoring escaped pipes and pipes in code spans. */
function splitTableRow(raw: string): string[] {
  const text = raw.trim();
  const body = text.startsWith("|") ? text.slice(1) : text;
  const withoutTrailing = body.endsWith("|") ? body.slice(0, -1) : body;
  const cells: string[] = [];
  let cell = "";
  let escaped = false;
  let inCode = false;

  for (const ch of withoutTrailing) {
    if (escaped) {
      cell += ch === "|" ? "|" : `\\${ch}`;
      escaped = false;
      continue;
    }
    if (ch === "\\") {
      escaped = true;
      continue;
    }
    if (ch === "`") inCode = !inCode;
    if (ch === "|" && !inCode) {
      cells.push(cell.trim());
      cell = "";
    } else {
      cell += ch;
    }
  }
  if (escaped) cell += "\\";
  cells.push(cell.trim());
  return cells;
}

function parseTableAlignment(separator: string): TableAlignment | undefined {
  const cell = separator.trim();
  if (!/^:?-{3,}:?$/.test(cell)) return undefined;
  if (cell.startsWith(":") && cell.endsWith(":")) return "center";
  if (cell.startsWith(":")) return "left";
  if (cell.endsWith(":")) return "right";
  return null;
}

/** Parse a GFM table block. Malformed candidates deliberately fall back to a paragraph. */
function parseTable(lines: string[]): Extract<MdBlockNode, { kind: "table" }> | null {
  if (lines.length < 2 || !lines[0].includes("|") || !lines[1].includes("|")) return null;
  const headers = splitTableRow(lines[0]);
  const separators = splitTableRow(lines[1]);
  if (headers.length === 0 || separators.length !== headers.length) return null;
  const alignments = separators.map(parseTableAlignment);
  if (alignments.some((alignment) => alignment === undefined)) return null;
  const columns = headers.length;
  const rows = lines.slice(2).map((line) => {
    const cells = splitTableRow(line);
    return Array.from({ length: columns }, (_, i) => cells[i] ?? "");
  });
  return { kind: "table", headers, alignments: alignments as TableAlignment[], rows };
}

/**
 * splitMarkdownBlocks() が切り出した 1 ブロックの種類を判定する純関数。
 * 見出し/水平線/フェンスコードは単独行 or 専用フェンスで判定、blockquote/ul/ol は
 * 全行が同じプレフィクスを持つ場合のみ（混在ブロックは素の段落として扱う＝安全側）。
 */
export function parseMarkdownBlock(raw: string): MdBlockNode {
  const lines = raw.split("\n");
  const first = lines[0] ?? "";

  const headingMatch = /^(#{1,6})\s+(.*)$/.exec(first);
  if (headingMatch && lines.length === 1) {
    return { kind: "heading", level: headingMatch[1].length, text: headingMatch[2].trim() };
  }

  if (lines.length === 1 && /^(-{3,}|\*{3,}|_{3,})\s*$/.test(first.trim())) {
    return { kind: "hr" };
  }

  const fenceMatch = /^\s*(```|~~~)(\S*)\s*$/.exec(first);
  if (fenceMatch) {
    const fence = fenceMatch[1];
    const lang = fenceMatch[2] || null;
    const codeLines = lines.slice(1);
    if (codeLines.length > 0 && new RegExp(`^\\s*${fence}\\s*$`).test(codeLines[codeLines.length - 1])) {
      codeLines.pop();
    }
    return { kind: "code", lang, code: codeLines.join("\n") };
  }

  const table = parseTable(lines);
  if (table) return table;

  if (lines.every((l) => /^\s*>/.test(l))) {
    return { kind: "blockquote", lines: lines.map((l) => l.replace(/^\s*>\s?/, "")) };
  }

  if (lines.every((l) => /^\s*[-*+]\s+/.test(l))) {
    return { kind: "ul", items: lines.map((l) => l.replace(/^\s*[-*+]\s+/, "")) };
  }

  if (lines.every((l) => /^\s*\d+[.)]\s+/.test(l))) {
    return { kind: "ol", items: lines.map((l) => l.replace(/^\s*\d+[.)]\s+/, "")) };
  }

  return { kind: "paragraph", text: raw };
}
