/**
 * コミット一覧（グラフ + 列）の幅・表示列設定を localStorage に永続化する軽量ヘルパ。
 * uiScale.ts / repoTabsPosition.ts と同じ形（pure / framework-agnostic）。
 *
 * ⚠️ 同時に別 agent が store/app.ts を編集中のため、新規の永続状態はここに置き、
 *    store/app.ts には一切触れない（衝突回避）。CommitGraphPanel は useState +
 *    このモジュールの getter/setter で完結させる（uiScale.ts のように zustand
 *    経由にはしない）。
 *
 * 扱う設定:
 * - グラフガター幅（SourceTree 風）: 既定は「数レーン分の固定幅」。laneCount が
 *   多いリポジトリでも幅いっぱいには広がらず、右端のドラッグハンドルでユーザーが
 *   広げ/狭められる。未設定時は getGraphGutterWidth() が null を返すので、呼び出し側が
 *   その時点の laneWidthPx から `DEFAULT_VISIBLE_LANES` 本分を都度計算すること
 *   （px 定数をここに固定しない）。
 * - Hash / Author / Date / Message 列の幅・表示可否。Message も他列と同じく固定幅・
 *   ドラッグリサイズ可能（常時表示なので visibility は持たない。collapse 防止に
 *   min-width は他列より広めに持つ）。
 * - 列の表示順（drag-and-drop reorder）: `CommitColumnId[]` を別ストレージキーで
 *   永続化する。呼び出し側（CommitGraphPanel）はヘッダー・行の両方をこの順序で
 *   map して描画する。Graph ガターはこの並びの対象外（常に左端固定）。
 */

export type CommitColumnId = "hash" | "message" | "author" | "date";

export interface CommitColumnWidths {
  hash: number;
  message: number;
  author: number;
  date: number;
}

export interface CommitColumnVisibility {
  hash: boolean;
  author: boolean;
  date: boolean;
}

const GRAPH_WIDTH_KEY = "gitgui.graphGutterWidthPx";
const COLUMN_WIDTHS_KEY = "gitgui.commitColumnWidthsPx";
const COLUMN_VISIBILITY_KEY = "gitgui.commitColumnVisibility";
const COLUMN_ORDER_KEY = "gitgui.commitColumnOrder";

/** 既定で見せるレーン数（「~4-6 lanes」の中央値）。laneCount がこれを超えても
 * ガターはこの幅で止まる。canvas 側は自身の width を超えた座標には単に描かれない
 * ため、これだけで自然にクリップになる（GraphCanvas 参照）。 */
export const DEFAULT_VISIBLE_LANES = 5;

export const MIN_GRAPH_WIDTH_PX = 32;
export const MAX_GRAPH_WIDTH_PX = 800;

export const MIN_COLUMN_WIDTH_PX = 48;
export const MAX_COLUMN_WIDTH_PX = 400;

/** Message は主要コンテンツなので他列より広い可変域を持つ（既定 320px、最小
 * ~120px、最大は他列よりずっと広く取り、長いコミットメッセージも読めるように
 * する）。 */
export const MIN_MESSAGE_COLUMN_WIDTH_PX = 120;
export const MAX_MESSAGE_COLUMN_WIDTH_PX = 960;

export const DEFAULT_COLUMN_WIDTHS: CommitColumnWidths = {
  hash: 84,
  message: 320,
  author: 128,
  date: 136,
};

export const DEFAULT_COLUMN_VISIBILITY: CommitColumnVisibility = {
  hash: true,
  author: true,
  date: true,
};

/** 列の既定表示順。Graph ガターはここに含まない（呼び出し側で常に左端固定）。 */
export const DEFAULT_COLUMN_ORDER: CommitColumnId[] = ["hash", "message", "author", "date"];

function clamp(n: number, min: number, max: number): number {
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, n));
}

export function clampGraphWidth(px: number): number {
  return clamp(px, MIN_GRAPH_WIDTH_PX, MAX_GRAPH_WIDTH_PX);
}

export function clampColumnWidth(px: number): number {
  return clamp(px, MIN_COLUMN_WIDTH_PX, MAX_COLUMN_WIDTH_PX);
}

export function clampMessageColumnWidth(px: number): number {
  return clamp(px, MIN_MESSAGE_COLUMN_WIDTH_PX, MAX_MESSAGE_COLUMN_WIDTH_PX);
}

/** ユーザーが一度もリサイズしていなければ null（呼び出し側が既定幅を計算する）。 */
export function getGraphGutterWidth(): number | null {
  if (typeof localStorage === "undefined") return null;
  const stored = localStorage.getItem(GRAPH_WIDTH_KEY);
  if (stored === null) return null;
  const n = Number.parseFloat(stored);
  return Number.isFinite(n) ? clampGraphWidth(n) : null;
}

export function setGraphGutterWidth(px: number): number {
  const clamped = clampGraphWidth(px);
  if (typeof localStorage !== "undefined") {
    localStorage.setItem(GRAPH_WIDTH_KEY, String(clamped));
  }
  return clamped;
}

export function getCommitColumnWidths(): CommitColumnWidths {
  if (typeof localStorage === "undefined") return DEFAULT_COLUMN_WIDTHS;
  try {
    const stored = localStorage.getItem(COLUMN_WIDTHS_KEY);
    if (!stored) return DEFAULT_COLUMN_WIDTHS;
    const parsed = JSON.parse(stored) as Partial<Record<keyof CommitColumnWidths, unknown>>;
    const pick = (v: unknown, fallback: number, clampFn: (n: number) => number) =>
      typeof v === "number" && Number.isFinite(v) ? clampFn(v) : fallback;
    return {
      hash: pick(parsed.hash, DEFAULT_COLUMN_WIDTHS.hash, clampColumnWidth),
      message: pick(parsed.message, DEFAULT_COLUMN_WIDTHS.message, clampMessageColumnWidth),
      author: pick(parsed.author, DEFAULT_COLUMN_WIDTHS.author, clampColumnWidth),
      date: pick(parsed.date, DEFAULT_COLUMN_WIDTHS.date, clampColumnWidth),
    };
  } catch {
    return DEFAULT_COLUMN_WIDTHS;
  }
}

export function setCommitColumnWidths(widths: CommitColumnWidths): CommitColumnWidths {
  const clamped: CommitColumnWidths = {
    hash: clampColumnWidth(widths.hash),
    message: clampMessageColumnWidth(widths.message),
    author: clampColumnWidth(widths.author),
    date: clampColumnWidth(widths.date),
  };
  if (typeof localStorage !== "undefined") {
    localStorage.setItem(COLUMN_WIDTHS_KEY, JSON.stringify(clamped));
  }
  return clamped;
}

export function getCommitColumnVisibility(): CommitColumnVisibility {
  if (typeof localStorage === "undefined") return DEFAULT_COLUMN_VISIBILITY;
  try {
    const stored = localStorage.getItem(COLUMN_VISIBILITY_KEY);
    if (!stored) return DEFAULT_COLUMN_VISIBILITY;
    const parsed = JSON.parse(stored) as Partial<Record<keyof CommitColumnVisibility, unknown>>;
    const pick = (v: unknown, fallback: boolean) => (typeof v === "boolean" ? v : fallback);
    return {
      hash: pick(parsed.hash, DEFAULT_COLUMN_VISIBILITY.hash),
      author: pick(parsed.author, DEFAULT_COLUMN_VISIBILITY.author),
      date: pick(parsed.date, DEFAULT_COLUMN_VISIBILITY.date),
    };
  } catch {
    return DEFAULT_COLUMN_VISIBILITY;
  }
}

export function setCommitColumnVisibility(v: CommitColumnVisibility): CommitColumnVisibility {
  if (typeof localStorage !== "undefined") {
    localStorage.setItem(COLUMN_VISIBILITY_KEY, JSON.stringify(v));
  }
  return v;
}

/** 保存値が「DEFAULT_COLUMN_ORDER の並べ替え（過不足なし）」であることを検証する。
 * 壊れた/古い形式の localStorage 値が来ても既定順にフォールバックさせるため。 */
function isValidColumnOrder(value: unknown): value is CommitColumnId[] {
  if (!Array.isArray(value) || value.length !== DEFAULT_COLUMN_ORDER.length) return false;
  const seen = new Set(value);
  if (seen.size !== DEFAULT_COLUMN_ORDER.length) return false;
  return DEFAULT_COLUMN_ORDER.every((id) => seen.has(id));
}

export function getCommitColumnOrder(): CommitColumnId[] {
  if (typeof localStorage === "undefined") return DEFAULT_COLUMN_ORDER;
  try {
    const stored = localStorage.getItem(COLUMN_ORDER_KEY);
    if (!stored) return DEFAULT_COLUMN_ORDER;
    const parsed: unknown = JSON.parse(stored);
    return isValidColumnOrder(parsed) ? parsed : DEFAULT_COLUMN_ORDER;
  } catch {
    return DEFAULT_COLUMN_ORDER;
  }
}

export function setCommitColumnOrder(order: CommitColumnId[]): CommitColumnId[] {
  const valid = isValidColumnOrder(order) ? order : DEFAULT_COLUMN_ORDER;
  if (typeof localStorage !== "undefined") {
    localStorage.setItem(COLUMN_ORDER_KEY, JSON.stringify(valid));
  }
  return valid;
}

/**
 * ドラッグ中の列 `draggedId` を、ドロップ先 `targetId` の直前/直後に差し込んだ
 * 新しい順序配列を返す純粋関数（テスト容易化のため export、CommitGraphPanel の
 * D&D ハンドラから呼ばれる）。同一列へのドロップは no-op で元の順序を返す。
 */
export function moveColumn(
  order: CommitColumnId[],
  draggedId: CommitColumnId,
  targetId: CommitColumnId,
  position: "before" | "after",
): CommitColumnId[] {
  if (draggedId === targetId) return order;
  const withoutDragged = order.filter((id) => id !== draggedId);
  const targetIndex = withoutDragged.indexOf(targetId);
  if (targetIndex === -1) return order;
  const insertAt = position === "before" ? targetIndex : targetIndex + 1;
  const next = withoutDragged.slice();
  next.splice(insertAt, 0, draggedId);
  return next;
}
