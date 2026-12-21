import type { CellModel, DrawingAnchor, SheetModel } from "../../domain/diff";

/** セル単位の差分ステータス。値の有無・一致で判定する（数式変更は formulaChanged で別途）。 */
export type CellDiffStatus = "same" | "added" | "removed" | "modified";

export interface DiffCell {
  /** 表示行（matched/added=newRow, removed=oldRow）と 1-based 列。 */
  row: number;
  col: number;
  oldValue?: string;
  newValue?: string;
  oldFormula?: string;
  newFormula?: string;
  status: CellDiffStatus;
  /** 数式が違う（値が同じでも true）。TSV では見えない「数式だけ変わった」を拾う。 */
  formulaChanged: boolean;
  oldComment?: string;
  newComment?: string;
  /** メモ/コメントが違う（値・数式が同じでも true）。formulaChanged と同じ両側存在ルール。 */
  commentChanged: boolean;
}

export type AlignedRowKind = "matched" | "added" | "removed";

/** 行 LCS で対応付けた 1 行分。matched は旧新両方、added は新のみ、removed は旧のみ。 */
export interface AlignedRow {
  kind: AlignedRowKind;
  /** 1-based。matched/removed で有効。 */
  oldRow?: number;
  /** 1-based。matched/added で有効。 */
  newRow?: number;
  /** 列昇順。値/式のあるセルのみ（疎）。 */
  cells: DiffCell[];
  /** kind!=="matched" もしくは行内に非 same / formulaChanged セルがあるか。 */
  changed: boolean;
}

export interface SheetDiff {
  /** 行 LCS アライン済みの表示行列（旧→新の対応順）。 */
  rows: AlignedRow[];
  maxCol: number;
  /** 1 行でも changed があるか。 */
  changed: boolean;
}

/**
 * 列番号（1-based）を Excel 形式の列名に変換する純関数。
 * 1→A, 26→Z, 27→AA, 52→AZ, 53→BA, 702→ZZ, 703→AAA。
 * 0 以下は "" を返す（不正入力の防御）。
 */
export function colNumToLetter(n: number): string {
  if (n <= 0) return "";
  let result = "";
  let x = n;
  while (x > 0) {
    const rem = (x - 1) % 26;
    result = String.fromCharCode(65 + rem) + result;
    x = Math.floor((x - 1) / 26);
  }
  return result;
}

export interface RowAlignment {
  kind: AlignedRowKind;
  oldRow?: number;
  newRow?: number;
}

/**
 * 行キー列 old/new を「同一行を LCS でアンカー、アンカー間ギャップは位置ペアで matched」方式で
 * 対応付ける純関数。挿入/削除の連鎖を消しつつ、1 セル変更は行内ハイライトを保つ。
 * - LCS メンバー（完全一致）→ matched。
 * - ギャップ内: O[k]↔N[k] を k<min まで matched、余った old は removed、余った new は added。
 * row 番号は 1-based（キー配列 index+1）。
 */
export function alignRows(oldKeys: string[], newKeys: string[]): RowAlignment[] {
  const m = oldKeys.length;
  const n = newKeys.length;

  // dp[i][j] = LCS 長（oldKeys[i..], newKeys[j..]）。
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] =
        oldKeys[i] === newKeys[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  // 一致アンカーを前から回収。
  const matches: { oi: number; nj: number }[] = [];
  let ai = 0;
  let aj = 0;
  while (ai < m && aj < n) {
    if (oldKeys[ai] === newKeys[aj]) {
      matches.push({ oi: ai, nj: aj });
      ai++;
      aj++;
    } else if (dp[ai + 1][aj] >= dp[ai][aj + 1]) {
      ai++;
    } else {
      aj++;
    }
  }

  const out: RowAlignment[] = [];
  let oi = 0;
  let nj = 0;
  const emitGap = (oEnd: number, nEnd: number) => {
    const oCount = oEnd - oi;
    const nCount = nEnd - nj;
    const pairs = Math.min(oCount, nCount);
    for (let k = 0; k < pairs; k++) {
      out.push({ kind: "matched", oldRow: oi + k + 1, newRow: nj + k + 1 });
    }
    for (let k = pairs; k < oCount; k++) out.push({ kind: "removed", oldRow: oi + k + 1 });
    for (let k = pairs; k < nCount; k++) out.push({ kind: "added", newRow: nj + k + 1 });
    oi = oEnd;
    nj = nEnd;
  };

  for (const mt of matches) {
    emitGap(mt.oi, mt.nj);
    out.push({ kind: "matched", oldRow: mt.oi + 1, newRow: mt.nj + 1 });
    oi = mt.oi + 1;
    nj = mt.nj + 1;
  }
  emitGap(m, n);

  return out;
}

/** 行のセル（col→CellModel）マップ。 */
function buildRowMaps(cells: CellModel[]): Map<number, Map<number, CellModel>> {
  const byRow = new Map<number, Map<number, CellModel>>();
  for (const c of cells) {
    let row = byRow.get(c.row);
    if (!row) {
      row = new Map<number, CellModel>();
      byRow.set(c.row, row);
    }
    row.set(c.col, c);
  }
  return byRow;
}

/** 行キー（値ベース）。列昇順に `col=value` を連結。セル無し=空行は ""。 */
function rowKeyOf(rowCells: Map<number, CellModel> | undefined): string {
  if (!rowCells || rowCells.size === 0) return "";
  return [...rowCells.keys()]
    .sort((a, b) => a - b)
    .map((c) => `${c}=${rowCells.get(c)!.value}`)
    .join("");
}

/**
 * old/new の SheetModel を「行 LCS アライン → 行内は列位置で突き合わせ」で差分する純関数。
 * 途中に 1 行挿入しても以降が全部「変更」に見える誤差分を解消する（挿入行だけ added）。
 * 行内のセル差分（same/modified/added/removed/formulaChanged）は従来ロジックを踏襲する。
 * 列 LCS は行わない（列は位置対応）。
 */
export function diffSheets(
  oldSheet: SheetModel | undefined,
  newSheet: SheetModel | undefined,
): SheetDiff {
  const oldCells = oldSheet?.cells ?? [];
  const newCells = newSheet?.cells ?? [];
  const oldByRow = buildRowMaps(oldCells);
  const newByRow = buildRowMaps(newCells);

  let oldMaxRow = 0;
  let newMaxRow = 0;
  let maxCol = 0;
  for (const c of oldCells) {
    if (c.row > oldMaxRow) oldMaxRow = c.row;
    if (c.col > maxCol) maxCol = c.col;
  }
  for (const c of newCells) {
    if (c.row > newMaxRow) newMaxRow = c.row;
    if (c.col > maxCol) maxCol = c.col;
  }

  const oldKeys: string[] = [];
  for (let r = 1; r <= oldMaxRow; r++) oldKeys.push(rowKeyOf(oldByRow.get(r)));
  const newKeys: string[] = [];
  for (let r = 1; r <= newMaxRow; r++) newKeys.push(rowKeyOf(newByRow.get(r)));

  const alignments = alignRows(oldKeys, newKeys);

  const rows: AlignedRow[] = [];
  let changed = false;

  for (const a of alignments) {
    const oldRowCells = a.oldRow != null ? oldByRow.get(a.oldRow) : undefined;
    const newRowCells = a.newRow != null ? newByRow.get(a.newRow) : undefined;
    const displayRow = a.newRow ?? a.oldRow ?? 0;

    const colsSet = new Set<number>();
    if (oldRowCells) for (const c of oldRowCells.keys()) colsSet.add(c);
    if (newRowCells) for (const c of newRowCells.keys()) colsSet.add(c);
    const cols = [...colsSet].sort((x, y) => x - y);

    const cells: DiffCell[] = [];
    let rowChanged = a.kind !== "matched";
    for (const col of cols) {
      const o = oldRowCells?.get(col);
      const n = newRowCells?.get(col);
      let status: CellDiffStatus;
      if (o && n) status = o.value === n.value ? "same" : "modified";
      else if (n) status = "added";
      else status = "removed";
      const formulaChanged = Boolean(o && n) && (o?.formula ?? "") !== (n?.formula ?? "");
      const commentChanged = Boolean(o && n) && (o?.comment ?? "") !== (n?.comment ?? "");
      if (status !== "same" || formulaChanged || commentChanged) rowChanged = true;
      cells.push({
        row: displayRow,
        col,
        oldValue: o?.value,
        newValue: n?.value,
        oldFormula: o?.formula,
        newFormula: n?.formula,
        status,
        formulaChanged,
        oldComment: o?.comment,
        newComment: n?.comment,
        commentChanged,
      });
    }

    if (rowChanged) changed = true;
    rows.push({ kind: a.kind, oldRow: a.oldRow, newRow: a.newRow, cells, changed: rowChanged });
  }

  return { rows, maxCol, changed };
}

// ── 図形/画像（drawings）の差分（P2） ──────────────────────────────

export type DrawingDiffStatus = "same" | "added" | "removed" | "moved" | "textChanged";

export interface DrawingDiff {
  /** 描画に使うアンカー（追加/変更/一致なら new 側、削除なら old 側）。 */
  anchor: DrawingAnchor;
  status: DrawingDiffStatus;
  /** moved/textChanged/same のとき、対応する旧側アンカー（before/after 比較用）。 */
  oldAnchor?: DrawingAnchor;
}

/**
 * drawing のマッチキー。画像は mediaName（同名なら同一と見なす）、図形は種別＋from セル
 * （同じ位置の図形を対応付け）。mediaName が無い画像は from セルにフォールバック。
 */
function drawingKey(d: DrawingAnchor): string {
  if (d.kind === "image") return `image@${d.mediaName ?? `${d.fromRow}:${d.fromCol}`}`;
  return `shape@${d.fromRow}:${d.fromCol}`;
}

/** アンカー座標（from/to）が一致するか。 */
function sameAnchorPos(a: DrawingAnchor, b: DrawingAnchor): boolean {
  return (
    a.fromRow === b.fromRow &&
    a.fromCol === b.fromCol &&
    (a.toRow ?? -1) === (b.toRow ?? -1) &&
    (a.toCol ?? -1) === (b.toCol ?? -1)
  );
}

/**
 * old/new の drawings（対象シート分に絞ったもの）を突き合わせて status を付ける純関数（v1）。
 * - 画像はキー=mediaName、図形はキー=種別+from セルでマッチ。
 * - added(新のみ)/removed(旧のみ)/moved(マッチしたが座標が違う)/textChanged(図形でテキストが違う)/same。
 *   moved と textChanged が同時なら moved を優先（座標が動いたのが目立つ変化なので）。
 * 返り値は old 由来（removed）→ new 由来 の順で、new 側は元の順序を保つ。
 */
export function diffDrawings(
  oldDrawings: DrawingAnchor[],
  newDrawings: DrawingAnchor[],
): DrawingDiff[] {
  const oldMap = new Map<string, DrawingAnchor>();
  for (const d of oldDrawings) if (!oldMap.has(drawingKey(d))) oldMap.set(drawingKey(d), d);
  const newMap = new Map<string, DrawingAnchor>();
  for (const d of newDrawings) if (!newMap.has(drawingKey(d))) newMap.set(drawingKey(d), d);

  const result: DrawingDiff[] = [];

  // 旧のみ（removed）を先に。
  for (const d of oldDrawings) {
    if (!newMap.has(drawingKey(d))) result.push({ anchor: d, status: "removed" });
  }

  // new 側を元順で。
  for (const d of newDrawings) {
    const o = oldMap.get(drawingKey(d));
    if (!o) {
      result.push({ anchor: d, status: "added" });
      continue;
    }
    if (!sameAnchorPos(o, d)) {
      result.push({ anchor: d, status: "moved", oldAnchor: o });
    } else if ((o.text ?? "") !== (d.text ?? "")) {
      result.push({ anchor: d, status: "textChanged", oldAnchor: o });
    } else {
      result.push({ anchor: d, status: "same", oldAnchor: o });
    }
  }

  return result;
}

// ── シートタブの [変更のみ|全部] フィルタ ──

export type SheetTabFilterMode = "changed" | "all";

/**
 * シートタブ一覧を表示モードに応じて絞り込む純関数。"all" はそのまま、"changed" は
 * changed=true のものだけ（タブ帯・シートメニューの両方に使う共通ロジック）。
 */
export function filterSheetTabs<T extends { changed: boolean }>(
  tabs: T[],
  mode: SheetTabFilterMode,
): T[] {
  return mode === "changed" ? tabs.filter((t) => t.changed) : tabs;
}

// ── グリッドの未変更行の折りたたみ（P: TSV は Monaco が畳むがグリッドは全行なので） ──

export type GridRowItem =
  | { type: "row"; row: number }
  | { type: "gap"; startRow: number; endRow: number; count: number };

/**
 * 1..maxRow のうち、changedRows の各行から ±context の行だけを表示行とし、連続する非表示行を
 * 1 つの gap にまとめた表示リストを返す純関数。row/gap の座標はすべて 1-based。
 * - changedRows: 差分のある行（呼び出し側が aligned 行の changed から作る 1-based index 集合）。
 * - 表示行は {type:"row",row}、連続する非表示行（1 行以上）は {type:"gap",startRow,endRow,count}。
 * - maxRow<=0 は []。changedRows 空なら全体が 1 つの gap になる。
 */
export function computeGridRows(
  maxRow: number,
  changedRows: Set<number>,
  context: number,
): GridRowItem[] {
  if (maxRow <= 0) return [];

  const show = new Set<number>();
  for (const r of changedRows) {
    for (let k = r - context; k <= r + context; k++) {
      if (k >= 1 && k <= maxRow) show.add(k);
    }
  }

  const items: GridRowItem[] = [];
  let gapStart: number | null = null;
  const flushGap = (endRow: number) => {
    if (gapStart != null) {
      items.push({ type: "gap", startRow: gapStart, endRow, count: endRow - gapStart + 1 });
      gapStart = null;
    }
  };

  for (let r = 1; r <= maxRow; r++) {
    if (show.has(r)) {
      flushGap(r - 1);
      items.push({ type: "row", row: r });
    } else if (gapStart == null) {
      gapStart = r;
    }
  }
  flushGap(maxRow);
  return items;
}
