import { tr } from "../../lib/i18n";
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Group, Panel, Separator } from "react-resizable-panels";

import type { ContentRef, DrawingAnchor, FileContent, SheetGeometry } from "../../domain/diff";
import { browseQueryKey, SpreadsheetSourceContext } from "../browse/browseFileSource";
import { useAppStore } from "../../store/app";
import { drawingRectPx } from "./sheetGeometry";
import { MonacoDiffSurface } from "../../surfaces/MonacoDiffSurface";
import { MediaCompareBody, type MediaSide } from "./MediaDiffView";
import { rowMatchesQuery } from "./spreadsheetGrid";
import {
  colNumToLetter,
  computeGridRows,
  diffDrawings,
  type AlignedRow,
  type CellDiffStatus,
  type DiffCell,
  type DrawingDiff,
  type DrawingDiffStatus,
  type GridRowItem,
  type SheetDiff,
} from "./spreadsheetDiff";

const ROW_HEIGHT = 24; // 固定行高（px）。可変行高は react-virtual が苦手なので固定。
const COL_WIDTH = 96; // 既定の列幅（px）。列見出しの境界ドラッグで可変。
const MIN_COL_WIDTH = 40; // ドラッグ時の最小列幅
const ROW_HEADER_WIDTH = 56; // 左端の行番号ヘッダ列の幅
const COL_HEADER_HEIGHT = 24; // 上端の列名ヘッダ行の高さ
// drawing の大きさは sheetGeometry（Excel の生データ）から算出するため、
// ここでの既定値は不要になった（to セルも ext も無い場合のフォールバックは
// sheetGeometry.drawingRectPx が 1 セル分で埋める）。
const GAP_HEIGHT = 22; // 折りたたみ gap（省略行）の separator 高さ
const GRID_CONTEXT = 2; // 変更行の前後に表示する行数（store に contextLines は無いので既定 2）

type DisplayMode = "value" | "formula";

/** ステータス別のセル背景 class（本文用）。テーマの error 紫再マップを避けるため直指定。 */
function statusClass(status: CellDiffStatus): string {
  switch (status) {
    case "modified":
      return "bg-amber-500/20";
    case "added":
      return "bg-green-500/15";
    case "removed":
      return "bg-red-500/15";
    case "same":
      return "";
  }
}

/** ステータス別の淡い背景 class（行番号ガター用。本文より薄く）。 */
function statusClassFaint(status: CellDiffStatus): string {
  switch (status) {
    case "modified":
      return "bg-amber-500/10";
    case "added":
      return "bg-green-500/10";
    case "removed":
      return "bg-red-500/10";
    case "same":
      return "";
  }
}

/** 日本語のステータス名（詳細モーダル用）。 */
function statusLabel(status: CellDiffStatus): string {
  switch (status) {
    case "modified":
      return tr("status.modified");
    case "added":
      return tr("status.added");
    case "removed":
      return tr("status.deleted");
    case "same":
      return tr("spreadsheetGridView.match");
  }
}

/** formula に先頭 "=" を補って表示（空/未定義は ""）。 */
function formulaText(formula: string | undefined): string {
  return formula ? `=${formula}` : "";
}

/** グリッドセルの表示テキスト（値モード / 式モード）。 */
function cellDisplayText(cell: DiffCell | undefined, mode: DisplayMode): string {
  if (!cell) return "";
  if (mode === "formula") {
    const f = cell.newFormula ?? cell.oldFormula;
    if (f) return `=${f}`;
  }
  return cell.newValue ?? cell.oldValue ?? "";
}

/**
 * クリックで詳細を開く価値があるか。値があるか、または数式を持つか（値が空でも
 * 数式セルは詳細で式を確認できる）。値も式も無い純粋な空セルのみ開かない。
 */
function cellHasContent(cell: DiffCell | undefined): boolean {
  if (!cell) return false;
  return (
    (cell.oldValue ?? "") !== "" ||
    (cell.newValue ?? "") !== "" ||
    Boolean(cell.oldFormula) ||
    Boolean(cell.newFormula) ||
    Boolean(cell.oldComment) ||
    Boolean(cell.newComment)
  );
}

/** セルにマウスオーバーしたときの説明（値変更 / 数式変更）。 */
function cellTitle(c: DiffCell): string | undefined {
  const parts: string[] = [];
  if (c.status === "modified") {
    parts.push(tr("spreadsheetGridView.oldNew", c.oldValue ?? "", c.newValue ?? ""));
  } else if (c.status === "added") {
    parts.push(tr("spreadsheetGridView.new", c.newValue ?? ""));
  } else if (c.status === "removed") {
    parts.push(tr("spreadsheetGridView.deleted", c.oldValue ?? ""));
  }
  if (c.formulaChanged) {
    parts.push(tr("spreadsheetGridView.legacyModern", c.oldFormula ?? tr("spreadsheetGridView.none"), c.newFormula ?? tr("spreadsheetGridView.none")));
  }
  if (c.commentChanged) {
    parts.push(tr("spreadsheetGridView.oldNoteNewNote", c.oldComment ?? tr("spreadsheetGridView.none"), c.newComment ?? tr("spreadsheetGridView.none")));
  }
  return parts.length > 0 ? parts.join("\n") : undefined;
}

/** aligned 行 → 行ガターの淡色ステータス（added=緑/removed=赤/変更あり=アンバー/無変更=null）。 */
function rowGutterStatus(row: AlignedRow): CellDiffStatus | null {
  if (row.kind === "added") return "added";
  if (row.kind === "removed") return "removed";
  if (row.changed) return "modified";
  return null;
}

interface SelectedCell {
  row: number;
  col: number;
  cell: DiffCell | undefined;
}

interface HoverInfo {
  row: number;
  col: number;
  rowStart: number;
  rowSize: number;
  colStart: number;
  colSize: number;
}

/**
 * 1 つの Monaco 差分サーフェス（side-by-side 固定）を持つパネル。
 * マウント時に生成、アンマウント時に dispose。automaticLayout:true なので、パネルの
 * ドラッグやモーダルの CSS リサイズに Monaco が自動追従する。「エディタで見る」の
 * 大サイズ Monaco 表示で使う。
 */
function CellDiffPane({
  label,
  path,
  oldText,
  newText,
  showWhitespace,
}: {
  label: string;
  path: string;
  oldText: string;
  newText: string;
  /** タブ→ / スペース· の可視化（既定 OFF）。 */
  showWhitespace: boolean;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const surfaceRef = useRef<MonacoDiffSurface | null>(null);

  useEffect(() => {
    const surface = new MonacoDiffSurface();
    surfaceRef.current = surface;
    if (containerRef.current) surface.mount(containerRef.current);
    surface.setSideBySide(true);
    return () => {
      surface.dispose();
      surfaceRef.current = null;
    };
  }, []);

  useEffect(() => {
    const surface = surfaceRef.current;
    if (!surface) return;
    const mkFC = (text: string): FileContent => ({
      path,
      text,
      encoding: "utf-8",
      isBinary: false,
      omitted: false,
    });
    surface.showDiff(mkFC(oldText), mkFC(newText), {
      ignoreTrimWhitespace: false,
      hideUnchangedRegions: false,
      renderWhitespace: showWhitespace ? "all" : "none",
    });
  }, [path, oldText, newText, showWhitespace]);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="shrink-0 border-b border-base-300 bg-base-200 px-2 py-0.5 text-[10px] font-medium opacity-70">
        {label}
      </div>
      <div ref={containerRef} className="relative min-h-0 flex-1" />
    </div>
  );
}

/**
 * 値/式の2カラム表示ボックス（空は「（空）」）。tone で差分色を出す:
 * old=赤系（削除色）/ new=緑系（追加色）/ neutral=無装飾。テーマの error 紫回避で明示 class。
 */
function ValueBox({ text, tone = "neutral" }: { text: string; tone?: "old" | "new" | "neutral" }) {
  const empty = text === "";
  const toneClass =
    tone === "old"
      ? "border border-red-500/30 bg-red-500/10 text-red-500"
      : tone === "new"
        ? "border border-green-500/30 bg-green-500/10 text-green-500"
        : "bg-base-200";
  return (
    <div
      className={`max-h-40 overflow-auto whitespace-pre-wrap break-words rounded px-2 py-1 font-mono text-xs ${toneClass} ${empty ? "opacity-50" : ""}`}
    >
      {empty ? tr("browseExplorer.empty") : text}
    </div>
  );
}

type CompactLayout = "side" | "inline";

/**
 * 自作コンパクト表示の 1 ブロック（値 or 式）。旧=赤 / 新=緑。
 * - side: 旧 | 新 を左右2カラム。
 * - inline: 旧 → 新 を縦積み（間隔を詰めて近接させる）。
 */
function DiffBlock({
  label,
  oldText,
  newText,
  layout,
}: {
  label: string;
  oldText: string;
  newText: string;
  layout: CompactLayout;
}) {
  return (
    <section>
      <div className="mb-1 text-[10px] font-medium opacity-70">{label}</div>
      {layout === "inline" ? (
        // 旧/新を縦積み。各 box の左に「旧」「新」ラベルを付けて境界を明示
        // （値に改行が含まれても旧新の切れ目が一目で分かる）。box は全幅・複数行表示。
        <div className="space-y-1">
          <div className="flex items-start gap-1.5">
            <span className="mt-0.5 shrink-0 rounded bg-red-500/10 px-1 text-[10px] font-semibold text-red-500">
              {tr("spreadsheetGridView.old")}
            </span>
            <div className="min-w-0 flex-1">
              <ValueBox text={oldText} tone="old" />
            </div>
          </div>
          <div className="flex items-start gap-1.5">
            <span className="mt-0.5 shrink-0 rounded bg-green-500/10 px-1 text-[10px] font-semibold text-green-500">
              {tr("spreadsheetGridView.new2")}
            </span>
            <div className="min-w-0 flex-1">
              <ValueBox text={newText} tone="new" />
            </div>
          </div>
        </div>
      ) : (
        // SideBySide: 旧 | 新 の2カラム（列見出しで旧/新が分かる）。
        <div className="grid grid-cols-2 gap-2">
          <div>
            <div className="mb-0.5 text-[10px] opacity-60">{tr("spreadsheetGridView.old")}{label}</div>
            <ValueBox text={oldText} tone="old" />
          </div>
          <div>
            <div className="mb-0.5 text-[10px] opacity-60">{tr("spreadsheetGridView.new2")}{label}</div>
            <ValueBox text={newText} tone="new" />
          </div>
        </div>
      )}
    </section>
  );
}

/**
 * セル差分詳細モーダル。既定は自作の軽量 side-by-side（旧 | 新 の2カラム）で、狭くても
 * 読める。char 単位ハイライトや長文が要るときは「エディタで見る」で大サイズの Monaco
 * side-by-side（値/式を縦積み＋ディバイダ）に切り替える。変更の無いブロックは非表示。
 */
function CellDetailModal({
  sheetName,
  sel,
  onClose,
  contentOnly = false,
}: {
  sheetName: string | undefined;
  sel: SelectedCell;
  onClose: () => void;
  /** 閲覧モード用: 旧/新の差分ではなくセルの内容だけを単一値で表示する（既定 false＝差分表示）。 */
  contentOnly?: boolean;
}) {
  const cell = sel.cell;
  const status: CellDiffStatus = cell?.status ?? "same";
  const addr = `${sheetName ? `${sheetName}!` : ""}${colNumToLetter(sel.col)}${sel.row}`;

  // モーダルのブロック表示はグリッドの formulaChanged（両側存在が条件）ではなく、
  // 旧/新の素の差で判定する。これで追加/削除セル（片側のみ）でも値・式が出る。
  const valueChanged = (cell?.oldValue ?? "") !== (cell?.newValue ?? "");
  const formulaChanged = (cell?.oldFormula ?? "") !== (cell?.newFormula ?? "");
  const commentChanged = (cell?.oldComment ?? "") !== (cell?.newComment ?? "");
  const noDiff = !valueChanged && !formulaChanged && !commentChanged;
  // 「エディタで見る」(Monaco) は値/式のみ対応。コメントのみの変更ではトグル自体を出さない
  // （出すと空の Group が開いてしまうため）。コンパクト表示のメモブロックで十分。
  const hasEditorDiff = valueChanged || formulaChanged;
  const currentValue = cell?.newValue ?? cell?.oldValue ?? "";

  const [editorOpen, setEditorOpen] = useState(false);
  // Inline/SideBySide と 空白可視化はストアに保持（モーダルを開き直しても記憶）。
  const compactLayout = useAppStore((s) => s.cellDetailLayout);
  const setCompactLayout = useAppStore((s) => s.setCellDetailLayout);
  const showWhitespace = useAppStore((s) => s.cellDetailShowWhitespace);
  const setShowWhitespace = useAppStore((s) => s.setCellDetailShowWhitespace);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  // ── 閲覧モード: 差分ではなくセルの内容だけを単一値で表示 ──
  // BrowseSpreadsheetView は diffSheets(sheet, sheet) で全セル old==new のため、旧/新の
  // 2 カラムや赤/緑・「→」は無意味。値/数式/メモを素の単一値フィールドで見せる。
  if (contentOnly) {
    // old==new 前提だが、片側のみ持つ合成ケースでも壊れないよう new を優先しフォールバック。
    const value = cell?.newValue ?? cell?.oldValue ?? "";
    const formula = cell?.newFormula ?? cell?.oldFormula;
    const comment = cell?.newComment ?? cell?.oldComment;
    return (
      <div className="modal modal-open" role="dialog">
        <div
          className="modal-box flex h-auto max-h-[70vh] w-[60vw] max-w-3xl flex-col overflow-hidden p-0"
          style={{ resize: "both", minWidth: 320, minHeight: 200 }}
        >
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-base-300 px-3 py-2">
            <div className="flex min-w-0 items-center gap-2">
              <h3 className="truncate font-mono text-sm font-semibold">{addr}</h3>
              <span className="shrink-0 text-xs opacity-70">{tr("spreadsheetGridView.cellContents")}</span>
            </div>
            <button
              type="button"
              className="btn btn-circle btn-xs btn-neutral"
              aria-label={tr("browseSpreadsheetView.close")}
              title={tr("errorDetailModal.closeEsc")}
              onClick={onClose}
            >
              ✕
            </button>
          </div>
          <div className="min-h-0 flex-1 space-y-3 overflow-auto p-3">
            <section>
              <div className="mb-1 text-[10px] font-medium opacity-70">{tr("spreadsheetGridView.value")}</div>
              <ValueBox text={value} />
            </section>
            {formula && (
              <section>
                <div className="mb-1 text-[10px] font-medium opacity-70">{tr("spreadsheetGridView.formula")}</div>
                <ValueBox text={formulaText(formula)} />
              </section>
            )}
            {comment && (
              <section>
                <div className="mb-1 text-[10px] font-medium opacity-70">{tr("spreadsheetGridView.note")}</div>
                <ValueBox text={comment} />
              </section>
            )}
          </div>
        </div>
        <div className="modal-backdrop" onClick={onClose} />
      </div>
    );
  }

  const header = (
    <div className="flex shrink-0 items-center justify-between gap-2 border-b border-base-300 px-3 py-2">
      <div className="flex min-w-0 items-center gap-2">
        <h3 className="truncate font-mono text-sm font-semibold">{addr}</h3>
        <span className="shrink-0 text-xs opacity-70">{tr("spreadsheetGridView.status")} {statusLabel(status)}</span>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {hasEditorDiff && editorOpen && (
          <button
            type="button"
            aria-pressed={showWhitespace}
            title={tr("spreadsheetGridView.showSpacesLineBreaks")}
            className={`btn btn-xs ${showWhitespace ? "btn-primary" : "btn-ghost border border-base-300"}`}
            onClick={() => setShowWhitespace(!showWhitespace)}
          >
            {tr("spreadsheetGridView.spacesLineBreaks")}
          </button>
        )}
        {hasEditorDiff &&
          (editorOpen ? (
            <button
              type="button"
              className="btn btn-ghost btn-xs border border-base-300"
              onClick={() => setEditorOpen(false)}
            >
              {tr("spreadsheetGridView.compactView")}
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-ghost btn-xs border border-base-300"
              onClick={() => setEditorOpen(true)}
            >
              {tr("spreadsheetGridView.viewInEditor")}
            </button>
          ))}
        <button
          type="button"
          className="btn btn-circle btn-xs btn-neutral"
          aria-label={tr("browseSpreadsheetView.close")}
          title={tr("errorDetailModal.closeEsc")}
          onClick={onClose}
        >
          ✕
        </button>
      </div>
    </div>
  );

  // ── エディタ（大サイズ Monaco）表示 ──
  if (editorOpen && hasEditorDiff) {
    return (
      <div className="modal modal-open" role="dialog">
        <div className="modal-box flex h-[80vh] max-h-[90vh] w-[90vw] max-w-[90vw] flex-col overflow-hidden p-0">
          {header}
          <Group orientation="vertical" className="min-h-0 min-w-0 flex-1">
            {valueChanged && (
              <Panel id="value" defaultSize={50} minSize={15} className="flex min-h-0 min-w-0 flex-col">
                <CellDiffPane
                  label={tr("spreadsheetGridView.value")}
                  path={tr("spreadsheetGridView.value2", addr)}
                  oldText={cell?.oldValue ?? ""}
                  newText={cell?.newValue ?? ""}
                  showWhitespace={showWhitespace}
                />
              </Panel>
            )}
            {valueChanged && formulaChanged && (
              <Separator className="h-1 shrink-0 bg-base-300 transition-colors hover:bg-primary" />
            )}
            {formulaChanged && (
              <Panel id="formula" defaultSize={50} minSize={15} className="flex min-h-0 min-w-0 flex-col">
                <CellDiffPane
                  label={tr("spreadsheetGridView.formula2")}
                  path={tr("spreadsheetGridView.formulas", addr)}
                  oldText={formulaText(cell?.oldFormula)}
                  newText={formulaText(cell?.newFormula)}
                  showWhitespace={showWhitespace}
                />
              </Panel>
            )}
          </Group>
        </div>
        <div className="modal-backdrop" onClick={onClose} />
      </div>
    );
  }

  // ── 既定: 自作コンパクト side-by-side ──
  return (
    <div className="modal modal-open" role="dialog">
      <div
        className="modal-box flex h-auto max-h-[70vh] w-[60vw] max-w-3xl flex-col overflow-hidden p-0"
        style={{ resize: "both", minWidth: 320, minHeight: 200 }}
      >
        {header}
        <div className="min-h-0 flex-1 space-y-3 overflow-auto p-3">
          {noDiff ? (
            <div className="flex flex-col items-center gap-2 py-4 text-center">
              <p className="text-xs opacity-70">{tr("spreadsheetGridView.noChangesToThisCell")}</p>
              <div className="w-full">
                <ValueBox text={currentValue} />
              </div>
            </div>
          ) : (
            <>
              {/* 表示レイアウト切替（左右2カラム / 縦積み） */}
              <div className="flex justify-end">
                <div className="join">
                  <button
                    type="button"
                    aria-pressed={compactLayout === "inline"}
                    className={`join-item btn btn-xs ${compactLayout === "inline" ? "btn-primary" : "btn-ghost border border-base-300"}`}
                    onClick={() => setCompactLayout("inline")}
                  >
                    Inline
                  </button>
                  <button
                    type="button"
                    aria-pressed={compactLayout === "side"}
                    className={`join-item btn btn-xs ${compactLayout === "side" ? "btn-primary" : "btn-ghost border border-base-300"}`}
                    onClick={() => setCompactLayout("side")}
                  >
                    SideBySide
                  </button>
                </div>
              </div>
              {valueChanged && (
                <DiffBlock
                  label={tr("spreadsheetGridView.value")}
                  oldText={cell?.oldValue ?? ""}
                  newText={cell?.newValue ?? ""}
                  layout={compactLayout}
                />
              )}
              {formulaChanged && (
                <DiffBlock
                  label={tr("spreadsheetGridView.formula2")}
                  oldText={formulaText(cell?.oldFormula)}
                  newText={formulaText(cell?.newFormula)}
                  layout={compactLayout}
                />
              )}
              {commentChanged && (
                <DiffBlock
                  label={tr("spreadsheetGridView.note")}
                  oldText={cell?.oldComment ?? ""}
                  newText={cell?.newComment ?? ""}
                  layout={compactLayout}
                />
              )}
            </>
          )}
        </div>
      </div>
      <div className="modal-backdrop" onClick={onClose} />
    </div>
  );
}

// ── 図形/画像オーバーレイ（P2） ──────────────────────────────────

/** status 別の枠 class（明示色。テーマ error 紫回避）。 */
function drawingBorderClass(status: DrawingDiffStatus): string {
  switch (status) {
    case "added":
      return "border-2 border-green-500";
    case "removed":
      return "border-2 border-dashed border-red-500";
    case "moved":
    case "textChanged":
      return "border-2 border-amber-500";
    case "same":
      return "border border-base-content/20";
  }
}

/** status 別のバッジ文言（same は無し）。 */
function drawingBadge(status: DrawingDiffStatus): { label: string; cls: string } | null {
  switch (status) {
    case "added":
      return { label: tr("status.added"), cls: "bg-green-500 text-white" };
    case "removed":
      return { label: tr("status.deleted"), cls: "bg-red-500 text-white" };
    case "moved":
      return { label: tr("spreadsheetGridView.move"), cls: "bg-amber-500 text-black" };
    case "textChanged":
      return { label: tr("status.modified"), cls: "bg-amber-500 text-black" };
    case "same":
      return null;
  }
}

/** 0-based fromCol/fromRow を表示用 A1 アドレスに（例 fromCol=1,fromRow=4 → "B5"）。 */
function anchorAddr(a: DrawingAnchor): string {
  return `${colNumToLetter(a.fromCol + 1)}${a.fromRow + 1}`;
}

function useSpreadsheetPart(
  path: string,
  contentRef: ContentRef | null | undefined,
  mediaName: string | undefined,
) {
  const source = useContext(SpreadsheetSourceContext);
  const repoPath = useAppStore((s) => s.repoPath);
  const enabled = Boolean(path && contentRef && mediaName);
  const q = useQuery({
    // repoPath 必須（リポジトリに紐づくクエリの不変条件）。別リポジトリの同名 xlsx が
    // 同じ埋め込み画像キャッシュを共有しないようにする。
    queryKey: browseQueryKey(["spreadsheetPart", repoPath, path, contentRef, mediaName], source),
    queryFn: ({ signal }) => source.spreadsheetPart(path, contentRef as ContentRef, mediaName as string, signal),
    enabled,
  });
  return { enabled, q };
}

/** spreadsheetPart で画像パーツを遅延取得して描画する。ghost で半透明（削除側）。 */
function DrawingImage({
  path,
  contentRef,
  mediaName,
  ghost = false,
}: {
  path: string;
  contentRef: ContentRef | null | undefined;
  mediaName: string | undefined;
  ghost?: boolean;
}) {
  const { enabled, q } = useSpreadsheetPart(path, contentRef, mediaName);
  if (!enabled) {
    return <div className="flex h-full w-full items-center justify-center text-[9px] opacity-40">{tr("spreadsheetGridView.none2")}</div>;
  }
  if (q.isLoading) {
    return <div className="flex h-full w-full items-center justify-center text-[9px] opacity-50">{tr("app.loading")}</div>;
  }
  if (!q.data) {
    return <div className="flex h-full w-full items-center justify-center text-[9px] opacity-40">{tr("spreadsheetGridView.noImage")}</div>;
  }
  return (
    <img
      src={q.data}
      alt={mediaName}
      draggable={false}
      className={`h-full w-full object-contain ${ghost ? "opacity-50" : ""}`}
    />
  );
}

/** spreadsheetPart 経由で xlsx 埋め込み画像を取得し、MediaCompareBody 用の MediaSide にする。 */
function useSpreadsheetMediaSide(
  path: string,
  contentRef: ContentRef | null | undefined,
  mediaName: string | undefined,
): MediaSide {
  const { enabled, q } = useSpreadsheetPart(path, contentRef, mediaName);
  if (!enabled) return { present: false, loading: false, url: null };
  return { present: true, loading: q.isLoading, url: q.data ?? null };
}

/**
 * drawing クリック時の詳細（画像=旧/新 before-after、図形=旧/新テキスト差分）。
 * 画像かつ差分ありのときは「画像差分を開く」でアプリ本体の MediaDiffView 相当
 * （ワイプ/ページ/並べて）に切り替えられる（CellDetailModal の「エディタで見る」と同じ形）。
 */
function DrawingDetailModal({
  dd,
  path,
  oldRef,
  newRef,
  onClose,
}: {
  dd: DrawingDiff;
  path: string;
  oldRef: ContentRef | null | undefined;
  newRef: ContentRef | null | undefined;
  onClose: () => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const a = dd.anchor;
  const isImage = a.kind === "image";
  // 旧/新それぞれの mediaName（removed は anchor が旧、added は旧なし）。
  const oldMedia =
    dd.status === "added" ? undefined : dd.status === "removed" ? a.mediaName : dd.oldAnchor?.mediaName;
  const newMedia = dd.status === "removed" ? undefined : a.mediaName;
  const oldText = dd.status === "added" ? "" : dd.status === "removed" ? (a.text ?? "") : (dd.oldAnchor?.text ?? "");
  const newText = dd.status === "removed" ? "" : (a.text ?? "");

  const badge = drawingBadge(dd.status);

  // 画像差分ビュー（MediaCompareBody）用のデータ取得。図形のときは enabled=false で無駄打ちしない。
  const oldMediaSide = useSpreadsheetMediaSide(path, oldRef, oldMedia);
  const newMediaSide = useSpreadsheetMediaSide(path, newRef, newMedia);
  const [mediaDiffOpen, setMediaDiffOpen] = useState(false);

  const header = (
    <div className="flex shrink-0 items-center justify-between gap-2 border-b border-base-300 px-3 py-2">
      <div className="flex min-w-0 items-center gap-2">
        <h3 className="truncate font-mono text-sm font-semibold">
          {isImage ? tr("spreadsheetGridView.image") : tr("spreadsheetGridView.shapes")} @ {anchorAddr(a)}
        </h3>
        {badge && <span className={`shrink-0 rounded px-1 text-[10px] ${badge.cls}`}>{badge.label}</span>}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {isImage &&
          (mediaDiffOpen ? (
            <button
              type="button"
              className="btn btn-ghost btn-xs border border-base-300"
              onClick={() => setMediaDiffOpen(false)}
            >
              {tr("spreadsheetGridView.compactView")}
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-ghost btn-xs border border-base-300"
              onClick={() => setMediaDiffOpen(true)}
            >
              {tr("spreadsheetGridView.openImageDiff")}
            </button>
          ))}
        <button
          type="button"
          className="btn btn-circle btn-xs btn-neutral"
          aria-label={tr("browseSpreadsheetView.close")}
          title={tr("errorDetailModal.closeEsc")}
          onClick={onClose}
        >
          ✕
        </button>
      </div>
    </div>
  );

  // ── 画像差分ビュー（ワイプ/ページ/並べて。アプリ本体の MediaDiffView と同じ描画本体） ──
  if (mediaDiffOpen && isImage) {
    return (
      <div className="modal modal-open" role="dialog">
        <div className="modal-box flex h-[85vh] max-h-[90vh] w-[90vw] max-w-[90vw] flex-col overflow-hidden p-0">
          {header}
          <div className="flex min-h-0 flex-1 flex-col">
            <MediaCompareBody kind="image" original={oldMediaSide} modified={newMediaSide} />
          </div>
        </div>
        <div className="modal-backdrop" onClick={onClose} />
      </div>
    );
  }

  return (
    <div className="modal modal-open" role="dialog">
      <div
        className="modal-box flex h-auto max-h-[80vh] w-[60vw] max-w-3xl flex-col overflow-hidden p-0"
        style={{ resize: "both", minWidth: 320, minHeight: 240 }}
      >
        {header}

        <div className="min-h-0 flex-1 overflow-auto p-3">
          {isImage ? (
            <div className="grid grid-cols-2 gap-2">
              <div>
                <div className="mb-0.5 text-[10px] text-red-500">{tr("spreadsheetGridView.old")}</div>
                <div className="flex h-64 items-center justify-center rounded border border-red-500/30 bg-base-200 p-1">
                  <DrawingImage path={path} contentRef={oldRef} mediaName={oldMedia} />
                </div>
              </div>
              <div>
                <div className="mb-0.5 text-[10px] text-green-500">{tr("spreadsheetGridView.new2")}</div>
                <div className="flex h-64 items-center justify-center rounded border border-green-500/30 bg-base-200 p-1">
                  <DrawingImage path={path} contentRef={newRef} mediaName={newMedia} />
                </div>
              </div>
            </div>
          ) : (
            <DiffBlock label={tr("spreadsheetGridView.text")} oldText={oldText} newText={newText} layout="side" />
          )}
        </div>
      </div>
      <div className="modal-backdrop" onClick={onClose} />
    </div>
  );
}

/**
 * P1: マージグリッド。old/new をマージした差分（SheetDiff）を仮想化グリッドで描画する。
 * 行・列とも仮想化（@tanstack/react-virtual）し、17k セル・112 列でも固まらない。
 *
 * - 行/列見出しはスクロールに遅延なく追従（ヘッダを別レイヤに分離し、scroll ハンドラ内で
 *   ref 経由に transform を直接更新＋各レンダー後の layout effect で再適用）。
 * - セル単位の差分色は常時表示（メイン）。変更行は行番号ガターだけ淡く色付け。
 * - ホバークロスヘア: マウス下の行・列がうっすら色づく（対応ヘッダも強調）。
 * - 列見出しの境界ドラッグで列幅可変（colWidths state → col virtualizer.measure()）。
 * - [値|式] トグルで全セルの表示内容を切替。セルクリックで詳細モーダル。
 */
export function SpreadsheetGridView({
  diff,
  sheetName,
  oldDrawings = [],
  newDrawings = [],
  partPath,
  oldRef,
  newRef,
  initialCollapse = true,
  contentOnly = false,
  sheetGeometry,
}: {
  diff: SheetDiff;
  sheetName?: string;
  /** アクティブシートに絞り込み済みの drawings（SpreadsheetDiffView が sheetIndex で filter）。 */
  oldDrawings?: DrawingAnchor[];
  newDrawings?: DrawingAnchor[];
  /** 画像パーツ遅延取得用の path（target のパス）と旧/新 ref。 */
  partPath?: string;
  oldRef?: ContentRef | null;
  newRef?: ContentRef | null;
  /** 未変更行の折りたたみの初期値（既定 true＝差分表示。閲覧モードの単一ファイル表示は
   *  「差分が無く全行 same」になるため false を渡して全行を展開表示する）。 */
  initialCollapse?: boolean;
  /** 閲覧モード用: セル詳細を差分ではなく内容表示にする（CellDetailModal に伝播）。既定 false。 */
  contentOnly?: boolean;
  /**
   * 表示中シートの行高・列幅（Excel の生データ）。図形/画像の**大きさ**を
   * Excel 実寸で描くために使う。未指定なら Excel の既定値（64px/20px）で計算する。
   */
  sheetGeometry?: SheetGeometry;
}) {
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
  const [displayMode, setDisplayMode] = useState<DisplayMode>("value");
  const [selected, setSelected] = useState<SelectedCell | null>(null);
  const [hovered, setHovered] = useState<HoverInfo | null>(null);
  const [showOverlay, setShowOverlay] = useState(true);
  const [selectedDrawing, setSelectedDrawing] = useState<DrawingDiff | null>(null);
  const [collapse, setCollapse] = useState(initialCollapse); // 未変更行の折りたたみ（既定 ON、閲覧モードは OFF）
  const [expandedRows, setExpandedRows] = useState<Set<number>>(() => new Set()); // 展開した gap の行
  const [rowQuery, setRowQuery] = useState(""); // 行フィルタ（テキスト検索）。空＝全行。
  // 列番号（1-based） → 列幅（px）。未登録は COL_WIDTH。
  const [colWidths, setColWidths] = useState<Map<number, number>>(() => new Map());

  // aligned 行ごとの col→DiffCell マップ（O(1) 参照）。
  const rowCellMaps = useMemo(
    () => diff.rows.map((r) => new Map(r.cells.map((c) => [c.col, c]))),
    [diff.rows],
  );

  // 差分のある aligned 行の 1-based インデックス集合（折りたたみのアンカー）。
  const changedRows = useMemo(() => {
    const s = new Set<number>();
    diff.rows.forEach((r, i) => {
      if (r.changed) s.add(i + 1);
    });
    return s;
  }, [diff.rows]);

  // 行フィルタにヒットする aligned 行の 1-based インデックス集合。クエリ空なら null（＝無効）。
  // rowMatchesQuery は純関数（spreadsheetGrid.ts, 単体テストあり）。
  const matchedRows = useMemo<Set<number> | null>(() => {
    if (rowQuery.trim() === "") return null;
    const s = new Set<number>();
    diff.rows.forEach((r, i) => {
      if (rowMatchesQuery(r, rowQuery)) s.add(i + 1);
    });
    return s;
  }, [diff.rows, rowQuery]);

  // 表示行リスト（aligned インデックス 1..rows.length 上で動く）。仮想化に渡す元リスト。
  // 折りたたみ（変更のみ）とテキストフィルタは AND で合成する:
  //  - 折りたたみ OFF: 全行が基本表示。フィルタありならヒット行のみ row、他は gap に畳む。
  //  - 折りたたみ ON : 変更±context（+展開 gap）が基本表示。フィルタありなら基本表示 ∩ ヒット行。
  // いずれも最終集合を computeGridRows(count, shown, 0) で row/gap 化する（context 0＝畳み）。
  const gridRows = useMemo<GridRowItem[]>(() => {
    const count = diff.rows.length;
    const hasQuery = matchedRows !== null;

    if (!collapse) {
      if (!hasQuery) {
        // 従来挙動（全 aligned 行を素通し）。
        const arr: GridRowItem[] = [];
        for (let r = 1; r <= count; r++) arr.push({ type: "row", row: r });
        return arr;
      }
      // フィルタあり: ヒット行だけを row、非ヒットの連続を gap に畳む。
      return computeGridRows(count, matchedRows, 0);
    }

    const anchors = expandedRows.size
      ? new Set<number>([...changedRows, ...expandedRows])
      : changedRows;
    const collapsedItems = computeGridRows(count, anchors, GRID_CONTEXT);
    if (!hasQuery) return collapsedItems;

    // フィルタあり: 折りたたみ表示行 ∩ ヒット行（AND）を shown にして畳み直す。
    const shown = new Set<number>();
    for (const it of collapsedItems) {
      if (it.type === "row" && matchedRows.has(it.row)) shown.add(it.row);
    }
    return computeGridRows(count, shown, 0);
  }, [collapse, diff.rows.length, changedRows, expandedRows, matchedRows]);

  // new 行番号 → 表示 y（content 座標、列ヘッダ高含めず）。オーバーレイ配置に使う。
  // 仮想化オフセットと一致させる（row=ROW_HEIGHT / gap=GAP_HEIGHT の累積）。
  const newRowToY = useMemo(() => {
    const map = new Map<number, number>();
    let y = 0;
    for (const item of gridRows) {
      if (item.type === "row") {
        const ar = diff.rows[item.row - 1];
        if (ar?.newRow != null) map.set(ar.newRow, y);
        y += ROW_HEIGHT;
      } else {
        y += GAP_HEIGHT;
      }
    }
    return map;
  }, [gridRows, diff.rows]);

  const expandGap = useCallback((item: Extract<GridRowItem, { type: "gap" }>) => {
    setExpandedRows((prev) => {
      const s = new Set(prev);
      for (let r = item.startRow; r <= item.endRow; r++) s.add(r);
      return s;
    });
  }, []);

  // 対象シートの drawings 差分（疎なので仮想化不要）。
  const drawingDiffs = useMemo(
    () => diffDrawings(oldDrawings, newDrawings),
    [oldDrawings, newDrawings],
  );
  const hasDrawings = drawingDiffs.length > 0;

  const getColWidth = useCallback(
    (col1: number) => colWidths.get(col1) ?? COL_WIDTH,
    [colWidths],
  );

  // 0-based 列 index の左端 x（＝その手前の全列幅の合計、行番号ヘッダ幅は含めない）。
  // drawings は疎（〜18個）なので線形和で十分。
  const colOffset = useCallback(
    (col0: number) => {
      let x = 0;
      for (let k = 1; k <= col0; k++) x += getColWidth(k);
      return x;
    },
    [getColWidth],
  );

  const rowVirtualizer = useVirtualizer({
    count: gridRows.length,
    getScrollElement: () => scrollEl,
    estimateSize: (index) => (gridRows[index]?.type === "gap" ? GAP_HEIGHT : ROW_HEIGHT),
    overscan: 8,
  });
  // gridRows（折りたたみ切替 / gap 展開 / シート差分）が変わったら測り直す。
  const rowMeasure = rowVirtualizer.measure;
  useEffect(() => {
    rowMeasure();
  }, [gridRows, rowMeasure]);
  const colVirtualizer = useVirtualizer({
    count: diff.maxCol,
    getScrollElement: () => scrollEl,
    estimateSize: (index) => getColWidth(index + 1),
    overscan: 4,
    horizontal: true,
  });

  // 列幅が変わったら col virtualizer に測り直させる。
  const colMeasure = colVirtualizer.measure;
  useEffect(() => {
    colMeasure();
  }, [colWidths, colMeasure]);

  // ── ヘッダのスクロール追従（遅延なし。ref 経由で transform を直接更新） ──
  const colHeaderTrackRef = useRef<HTMLDivElement | null>(null);
  const rowHeaderTrackRef = useRef<HTMLDivElement | null>(null);
  const cornerRef = useRef<HTMLDivElement | null>(null);
  const scrollPosRef = useRef({ top: 0, left: 0 });
  const rafRef = useRef<number | null>(null);

  const applyHeaderTransforms = useCallback(() => {
    const { top, left } = scrollPosRef.current;
    if (colHeaderTrackRef.current)
      colHeaderTrackRef.current.style.transform = `translateY(${top}px)`;
    if (rowHeaderTrackRef.current)
      rowHeaderTrackRef.current.style.transform = `translateX(${left}px)`;
    if (cornerRef.current) cornerRef.current.style.transform = `translate(${left}px, ${top}px)`;
  }, []);

  const onScroll = useCallback(
    (e: React.UIEvent<HTMLDivElement>) => {
      const el = e.currentTarget;
      scrollPosRef.current = { top: el.scrollTop, left: el.scrollLeft };
      setHovered(null); // スクロール中はクロスヘアを消す
      if (rafRef.current == null) {
        rafRef.current = requestAnimationFrame(() => {
          rafRef.current = null;
          applyHeaderTransforms();
        });
      }
    },
    [applyHeaderTransforms],
  );

  // 各レンダー後（仮想化で新しいヘッダセルが増えたとき等）に transform を再適用して
  // 同フレーム追従を保証する（paint 前に反映）。
  useLayoutEffect(() => {
    applyHeaderTransforms();
  });

  useEffect(() => {
    return () => {
      if (rafRef.current != null) cancelAnimationFrame(rafRef.current);
    };
  }, []);

  // ── 列幅ドラッグ ──
  const colDragRef = useRef<{ col: number; startX: number; startWidth: number } | null>(null);
  const onColDragMove = useCallback((e: PointerEvent) => {
    const d = colDragRef.current;
    if (!d) return;
    const w = Math.max(MIN_COL_WIDTH, d.startWidth + (e.clientX - d.startX));
    setColWidths((prev) => {
      const m = new Map(prev);
      m.set(d.col, w);
      return m;
    });
  }, []);
  const onColDragUp = useCallback(() => {
    colDragRef.current = null;
    window.removeEventListener("pointermove", onColDragMove);
    window.removeEventListener("pointerup", onColDragUp);
  }, [onColDragMove]);
  const startColDrag = useCallback(
    (e: React.PointerEvent, col: number, startWidth: number) => {
      e.preventDefault();
      e.stopPropagation();
      colDragRef.current = { col, startX: e.clientX, startWidth };
      window.addEventListener("pointermove", onColDragMove);
      window.addEventListener("pointerup", onColDragUp);
    },
    [onColDragMove, onColDragUp],
  );
  useEffect(() => {
    return () => {
      window.removeEventListener("pointermove", onColDragMove);
      window.removeEventListener("pointerup", onColDragUp);
    };
  }, [onColDragMove, onColDragUp]);

  const rowItems = rowVirtualizer.getVirtualItems();
  const colItems = colVirtualizer.getVirtualItems();
  const totalH = rowVirtualizer.getTotalSize();
  const totalW = colVirtualizer.getTotalSize();

  const empty = diff.rows.length === 0 || diff.maxCol === 0;

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {/* ── グリッドヘッダ: 値/式 表示トグル ── */}
      <div className="flex shrink-0 items-center gap-2 border-b border-base-300 px-2 py-1 text-xs">
        <div className="join">
          <button
            type="button"
            aria-pressed={displayMode === "value"}
            className={`join-item btn btn-xs ${displayMode === "value" ? "btn-primary" : "btn-ghost border border-base-300"}`}
            onClick={() => setDisplayMode("value")}
          >
            {tr("spreadsheetGridView.value")}
          </button>
          <button
            type="button"
            aria-pressed={displayMode === "formula"}
            className={`join-item btn btn-xs ${displayMode === "formula" ? "btn-primary" : "btn-ghost border border-base-300"}`}
            onClick={() => setDisplayMode("formula")}
          >
            {tr("spreadsheetGridView.formula2")}
          </button>
        </div>
        {/* 未変更行の折りたたみ ON/OFF（既定 ON）。 */}
        <button
          type="button"
          aria-pressed={collapse}
          title={tr("spreadsheetGridView.collapseUnchangedRows")}
          className={`btn btn-xs ${collapse ? "btn-primary" : "btn-ghost border border-base-300"}`}
          onClick={() => setCollapse((v) => !v)}
        >
          {tr("spreadsheetGridView.collapse")}
        </button>
        {/* 図形/画像オーバーレイ ON/OFF（drawings があるときだけ表示。既定 ON）。 */}
        {hasDrawings && (
          <button
            type="button"
            aria-pressed={showOverlay}
            title={tr("spreadsheetGridView.shapeImageOverlay")}
            className={`btn btn-xs ${showOverlay ? "btn-primary" : "btn-ghost border border-base-300"}`}
            onClick={() => setShowOverlay((v) => !v)}
          >
            🖼
          </button>
        )}
        <span className="opacity-60">{tr("spreadsheetGridView.clickACellForDetails")}</span>
        {/* 行フィルタ（テキスト検索）。差分・閲覧の両モードで有効。右寄せで配置。 */}
        <div className="ml-auto flex shrink-0 items-center gap-2">
          {matchedRows !== null && (
            <span className="opacity-60">
              {diff.rows.length} {tr("spreadsheetGridView.rows")} {matchedRows.size} {tr("sshSettingsTab.line")}
            </span>
          )}
          <input
            type="search"
            value={rowQuery}
            onChange={(e) => setRowQuery(e.target.value)}
            placeholder={tr("spreadsheetGridView.searchRows")}
            aria-label={tr("spreadsheetGridView.findRow")}
            className="input input-xs input-bordered w-40"
          />
        </div>
      </div>

      {empty ? (
        <div className="flex flex-1 items-center justify-center p-4 text-xs opacity-70">
          {tr("spreadsheetGridView.emptySheet")}
        </div>
      ) : (
        <div
          ref={setScrollEl}
          onScroll={onScroll}
          onMouseLeave={() => setHovered(null)}
          className="relative min-h-0 flex-1 overflow-auto bg-base-100 text-[11px]"
        >
          <div
            style={{
              width: ROW_HEADER_WIDTH + totalW,
              height: COL_HEADER_HEIGHT + totalH,
              position: "relative",
            }}
          >
            {/* ── ボディ（row = セル行 / gap = 省略 separator） ── */}
            {rowItems.map((vi) => {
              const item = gridRows[vi.index];
              if (!item) return null;
              if (item.type === "gap") {
                return (
                  <div
                    key={`gap-${vi.index}`}
                    className="absolute z-[1] flex cursor-pointer items-center justify-center border-b border-base-300 bg-base-200/70 text-[10px] opacity-70 hover:bg-base-300"
                    style={{
                      left: ROW_HEADER_WIDTH,
                      top: COL_HEADER_HEIGHT + vi.start,
                      width: totalW,
                      height: vi.size,
                    }}
                    title={tr("spreadsheetGridView.clickToExpand")}
                    onClick={() => expandGap(item)}
                  >
                    ⋯ {item.count} {tr("spreadsheetGridView.rowsOmittedClickToExpand")}
                  </div>
                );
              }
              // item.row は aligned インデックス（1-based）。実際の表示行番号は別。
              const alignedIdx = item.row;
              const ar = diff.rows[alignedIdx - 1];
              const cellByCol = rowCellMaps[alignedIdx - 1];
              const displayRow = ar?.newRow ?? ar?.oldRow ?? alignedIdx;
              return colItems.map((c) => {
                const col = c.index + 1;
                const cell = cellByCol?.get(col);
                const text = cellDisplayText(cell, displayMode);
                const bg = cell ? statusClass(cell.status) : "";
                const strike = cell?.status === "removed" ? "line-through" : "";
                const clickable = cellHasContent(cell);
                // 数式を持つセルは常時 ᶠ を出す（謎の空白セルの解消）。数式変更時は明色、
                // それ以外（値だけ / 変更なしの数式）は控えめな薄色。
                const hasFormula = Boolean(cell?.oldFormula || cell?.newFormula);
                // メモ/コメント: 変更時は明色（sky）、変更なしでもメモがあれば控えめな薄色。
                const hasComment = Boolean(cell?.oldComment || cell?.newComment);
                return (
                  <div
                    key={`${alignedIdx}:${col}`}
                    title={cell ? cellTitle(cell) : undefined}
                    onMouseEnter={() =>
                      setHovered({
                        row: alignedIdx,
                        col,
                        rowStart: vi.start,
                        rowSize: vi.size,
                        colStart: c.start,
                        colSize: c.size,
                      })
                    }
                    onClick={() => {
                      if (clickable) setSelected({ row: displayRow, col, cell });
                    }}
                    className={`absolute overflow-hidden whitespace-nowrap border-b border-r border-base-300 leading-6 ${bg} ${strike} ${clickable ? "cursor-pointer" : ""}`}
                    style={{
                      left: ROW_HEADER_WIDTH + c.start,
                      top: COL_HEADER_HEIGHT + vi.start,
                      width: c.size,
                      height: vi.size,
                    }}
                  >
                    {hasFormula && (
                      <span
                        className={`pointer-events-none absolute left-0.5 top-0 text-[9px] font-bold ${cell?.formulaChanged ? "text-sky-500" : "text-base-content/40"}`}
                        aria-label={cell?.formulaChanged ? tr("spreadsheetGridView.formulaChanged") : tr("spreadsheetGridView.formulaCell")}
                      >
                        ᶠ
                      </span>
                    )}
                    {hasComment && (
                      <span
                        className={`pointer-events-none absolute right-0.5 top-0 text-[9px] font-bold ${cell?.commentChanged ? "text-amber-500" : "text-sky-500/50"}`}
                        aria-label={cell?.commentChanged ? tr("spreadsheetGridView.noteChanged") : tr("spreadsheetGridView.hasNote")}
                        title={tr("spreadsheetGridView.oldNoteNewNote", cell?.oldComment ?? tr("spreadsheetGridView.none"), cell?.newComment ?? tr("spreadsheetGridView.none"))}
                      >
                        💬
                      </span>
                    )}
                    <span className={`block px-1 ${hasFormula ? "pl-3" : ""}`}>{text}</span>
                  </div>
                );
              });
            })}

            {/* ── ホバークロスヘア（行・列の淡い帯。スクロールで消える） ── */}
            {hovered && (
              <>
                <div
                  className="pointer-events-none absolute z-[5] bg-base-content/5"
                  style={{
                    left: ROW_HEADER_WIDTH + hovered.colStart,
                    top: 0,
                    width: hovered.colSize,
                    height: COL_HEADER_HEIGHT + totalH,
                  }}
                />
                <div
                  className="pointer-events-none absolute z-[5] bg-base-content/5"
                  style={{
                    left: 0,
                    top: COL_HEADER_HEIGHT + hovered.rowStart,
                    width: ROW_HEADER_WIDTH + totalW,
                    height: hovered.rowSize,
                  }}
                />
              </>
            )}

            {/* ── 図形/画像オーバーレイ（本文セルの上・ヘッダの下）。sizer 内の content 座標に
                置くので、本文セル同様ネイティブスクロールで同期する（transform 不要）。 ── */}
            {showOverlay &&
              drawingDiffs.map((dd, i) => {
                const a = dd.anchor;
                // アンカーは new 側の行（0-based fromRow → new 行 fromRow+1）。その aligned 行が
                // 表示中でなければ（gap 折りたたみ / 削除で消えた）描画しない。
                const dispY = newRowToY.get(a.fromRow + 1);
                if (dispY == null) return null;
                const dRef = dd.status === "removed" ? oldRef : newRef;
                const x = ROW_HEADER_WIDTH + colOffset(a.fromCol);
                const y = COL_HEADER_HEIGHT + dispY;
                // 大きさは **Excel の生データ**（行高・列幅・EMU オフセット/ext）から出す。
                // ビューアのセル寸法（固定行高・独自の列幅）は実際の Excel と一致していない
                // ので、そこから逆算しても正しい寸法にならない（縦横比が崩れる・
                // oneCellAnchor の実寸が無視される）。sheetGeometry は Excel の値だけで
                // 自己完結して計算するので、ビューアの都合に左右されず static に決まる。
                //
                // 位置（x/y）はアンカーセルに合わせたまま置く。大きさだけ実寸にすると
                // 「どのセルに紐づく図形か」は見失わずに、形は正しくなる。
                const excelRect = drawingRectPx(sheetGeometry, a);
                const w = excelRect.width;
                const h = excelRect.height;
                const badge = drawingBadge(dd.status);
                // 差分表示では、差分の無い（same）図形/画像はクリックしても詳細を開かない。
                //
                // ただし閲覧モード（contentOnly）は「同一シート同士の差分」を素のグリッドとして
                // 描くので**全要素が status="same"**。差分の有無だけで閉じると、閲覧では画像も
                // テキストボックスも一切開けなくなっていた（セル側は cellHasContent で
                // 内容の有無を見ているので開けており、そこと挙動が食い違っていた）。
                const hasDiff = dd.status !== "same";
                const canOpen = contentOnly || hasDiff;
                return (
                  <div
                    key={`draw-${i}`}
                    className={`absolute z-[6] overflow-hidden rounded bg-base-100/85 ${drawingBorderClass(dd.status)} ${canOpen ? "cursor-pointer" : ""}`}
                    style={{ left: x, top: y, width: w, height: h }}
                    title={`${a.kind === "image" ? tr("spreadsheetGridView.image") : tr("spreadsheetGridView.shapes")} @ ${anchorAddr(a)}${badge ? `（${badge.label}）` : ""}`}
                    onClick={() => {
                      if (canOpen) setSelectedDrawing(dd);
                    }}
                  >
                    {badge && (
                      <span className={`absolute right-0 top-0 z-10 rounded-bl px-1 text-[9px] ${badge.cls}`}>
                        {badge.label}
                      </span>
                    )}
                    {a.kind === "image" && a.mediaName ? (
                      <DrawingImage
                        path={partPath ?? ""}
                        contentRef={dRef}
                        mediaName={a.mediaName}
                        ghost={dd.status === "removed"}
                      />
                    ) : (
                      <div className="h-full w-full overflow-auto whitespace-pre-wrap break-words p-1 text-[10px] leading-tight">
                        {a.text ?? tr("spreadsheetGridView.shape")}
                      </div>
                    )}
                  </div>
                );
              })}

            {/* ── 列名ヘッダ行（別レイヤ。translateY で縦スクロールに追従） ── */}
            <div ref={colHeaderTrackRef} className="absolute left-0 top-0 z-10" style={{ willChange: "transform" }}>
              {colItems.map((c) => {
                const col = c.index + 1;
                const hot = hovered?.col === col;
                return (
                  <div
                    key={`colh-${c.index}`}
                    className={`absolute flex items-center justify-center border-b border-r border-base-300 font-medium ${hot ? "bg-base-300" : "bg-base-200"}`}
                    style={{
                      left: ROW_HEADER_WIDTH + c.start,
                      top: 0,
                      width: c.size,
                      height: COL_HEADER_HEIGHT,
                    }}
                  >
                    {colNumToLetter(col)}
                    {/* 列幅ドラッグハンドル（右境界） */}
                    <div
                      className="absolute right-0 top-0 h-full w-1 cursor-col-resize hover:bg-primary"
                      onPointerDown={(e) => startColDrag(e, col, c.size)}
                    />
                  </div>
                );
              })}
            </div>

            {/* ── 行番号ヘッダ列（別レイヤ。translateX で横スクロールに追従。変更行は淡色） ── */}
            <div ref={rowHeaderTrackRef} className="absolute left-0 top-0 z-10" style={{ willChange: "transform" }}>
              {rowItems.map((vi) => {
                const item = gridRows[vi.index];
                if (!item) return null;
                if (item.type === "gap") {
                  return (
                    <div
                      key={`rowh-gap-${vi.index}`}
                      className="absolute flex items-center justify-center border-b border-r border-base-300 bg-base-200 text-[10px] opacity-60"
                      style={{
                        left: 0,
                        top: COL_HEADER_HEIGHT + vi.start,
                        width: ROW_HEADER_WIDTH,
                        height: vi.size,
                      }}
                    >
                      ⋯
                    </div>
                  );
                }
                const alignedIdx = item.row;
                const ar = diff.rows[alignedIdx - 1];
                const hot = hovered?.row === alignedIdx;
                const gutter = ar ? rowGutterStatus(ar) : null;
                const faint = gutter ? statusClassFaint(gutter) : "";
                // 表示行番号: matched/added=newRow, removed=oldRow。挿入/削除で番号が飛ぶのは正常。
                const isRemoved = ar?.kind === "removed";
                const displayRow = ar?.newRow ?? ar?.oldRow ?? alignedIdx;
                // 不透明な base の上に、変更行の淡色を overlay で乗せる（see-through 防止）。
                const bg = hot ? "bg-base-300" : "bg-base-200";
                return (
                  <div
                    key={`rowh-${vi.index}`}
                    title={isRemoved ? tr("spreadsheetGridView.deletedRowsOld", displayRow) : undefined}
                    className={`absolute flex items-center justify-center border-b border-r border-base-300 font-medium ${bg}`}
                    style={{
                      left: 0,
                      top: COL_HEADER_HEIGHT + vi.start,
                      width: ROW_HEADER_WIDTH,
                      height: vi.size,
                    }}
                  >
                    {faint && <span className={`pointer-events-none absolute inset-0 ${faint}`} />}
                    <span className={`relative ${isRemoved ? "text-red-500 line-through" : ""}`}>
                      {displayRow}
                    </span>
                  </div>
                );
              })}
            </div>

            {/* ── 左上コーナー（両方に追従して最前面） ── */}
            <div ref={cornerRef} className="absolute left-0 top-0 z-20" style={{ willChange: "transform" }}>
              <div
                className="border-b border-r border-base-300 bg-base-300"
                style={{ width: ROW_HEADER_WIDTH, height: COL_HEADER_HEIGHT }}
              />
            </div>
          </div>
        </div>
      )}

      {selected && (
        <CellDetailModal
          key={`${selected.row}:${selected.col}`}
          sheetName={sheetName}
          sel={selected}
          onClose={() => setSelected(null)}
          contentOnly={contentOnly}
        />
      )}

      {selectedDrawing && (
        <DrawingDetailModal
          dd={selectedDrawing}
          path={partPath ?? ""}
          oldRef={oldRef}
          newRef={newRef}
          onClose={() => setSelectedDrawing(null)}
        />
      )}
    </div>
  );
}
