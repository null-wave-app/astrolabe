import { tr } from "../../lib/i18n";
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { workspace } from "../../services";
import type { ContentRef, FileContent, SpreadsheetModel } from "../../domain/diff";
import { shouldWarnBeforeOpeningLargeFile } from "../../lib/largeFilePrefs";
import { MonacoDiffSurface } from "../../surfaces/MonacoDiffSurface";
import { useAppStore } from "../../store/app";
import { useFileContentOrEmpty } from "./DiffSurfaceView";
import type { DiffTarget } from "./diffTarget";
import {
  delimiterForPath,
  delimitedToSpreadsheetModel,
  parseDelimited,
  type Delimiter,
} from "./delimitedText";
import { sheetToTsv } from "./spreadsheetGrid";
import { diffSheets, filterSheetTabs, type SheetTabFilterMode } from "./spreadsheetDiff";
import { SpreadsheetGridView } from "./SpreadsheetGridView";
import { MacroDiffView } from "./MacroDiffView";

const EMPTY_MODEL: SpreadsheetModel = { sheets: [], media: [], macros: [], drawings: [], unsupported: false };

/** SpreadsheetViewerBody が受け取る片側モデルの取得結果。data 未取得=読み込み中、isError=取得失敗。 */
export interface SpreadsheetModelResult {
  data: SpreadsheetModel | undefined;
  isError: boolean;
}

/** ref === null の側は synthetic な空モデルを即座に返す（バックエンド呼び出し不要）。
 * useFileContentOrEmpty (DiffSurfaceView.tsx) と同じ形。 */
function useSpreadsheetModelOrEmpty(
  repoPath: string | null,
  path: string | undefined,
  ref: ContentRef | null | undefined,
): SpreadsheetModelResult {
  const enabled = Boolean(repoPath && path && ref);
  const query = useQuery({
    queryKey: ["spreadsheetModel", repoPath, path, ref],
    queryFn: ({ signal }) => workspace.spreadsheetModel(path as string, ref as ContentRef, signal),
    enabled,
  });

  if (!path) return { data: undefined, isError: false };
  if (!ref) return { data: EMPTY_MODEL, isError: false };
  return { data: query.data, isError: query.isError };
}

function useFileSizeOrZero(
  repoPath: string | null,
  path: string,
  ref: ContentRef | null,
): { data: number | undefined; isLoading: boolean; isError: boolean } {
  const enabled = Boolean(repoPath && path && ref);
  const query = useQuery({
    queryKey: ["fileSize", repoPath, path, ref],
    queryFn: () => workspace.fileSize(path, ref as ContentRef),
    enabled,
  });
  if (!ref) return { data: 0, isLoading: false, isError: false };
  return { data: query.data, isLoading: query.isLoading, isError: query.isError };
}

/** target.path のファイル名部分（末尾セグメント）。単一シートのシート名に使う。 */
function baseName(path: string): string {
  const seg = path.split(/[\\/]/).pop();
  return seg && seg.length > 0 ? seg : path;
}

/**
 * useFileContentOrEmpty の結果（FileContent）を、パーサ経由で ModelResult に変換する。
 * 取得失敗・読み込み中はそのまま伝播し、本文が来たら parseDelimited → モデル化する。
 */
function textToModelResult(
  res: { data: FileContent | undefined; isError: boolean },
  delimiter: Delimiter,
  sheetName: string,
): SpreadsheetModelResult {
  if (res.isError) return { data: undefined, isError: true };
  if (!res.data) return { data: undefined, isError: false };
  const rows = parseDelimited(res.data.text, delimiter);
  return { data: delimitedToSpreadsheetModel(rows, sheetName), isError: false };
}

/**
 * スプレッドシート差分ビューのルーター。拡張子から取得経路を分岐する:
 * - .xlsx/.xlsm → バックエンドの OOXML モデル（OoxmlSpreadsheetDiffView）。
 * - .csv/.tsv   → 本文テキストをフロントでパースしたモデル（DelimitedDiffView）。
 * どちらの経路でも描画・差分本体（SpreadsheetViewerBody）は同一。フックの呼び出し順を
 * 一定に保つため、経路ごとにフックを持つラッパーへ分け（この関数自体はフックを呼ばない）、
 * 上位（DiffSurfaceView）が target.path を key にしているので path が変われば作り直される。
 */
export function SpreadsheetDiffView({ target }: { target: DiffTarget }) {
  const delimiter = delimiterForPath(target.path);
  if (delimiter) {
    return <DelimitedDiffView target={target} delimiter={delimiter} />;
  }
  return <OoxmlSpreadsheetDiffView target={target} />;
}

/** .xlsx/.xlsm: バックエンドの spreadsheetModel を旧/新それぞれ取得して本体へ渡す。 */
function OoxmlSpreadsheetDiffView({ target }: { target: DiffTarget }) {
  const repoPath = useAppStore((s) => s.repoPath);
  const thresholdMiB = useAppStore((s) => s.largeFileSoftWarningThresholdMiB);
  const [approvedKey, setApprovedKey] = useState<string | null>(null);
  const originalSize = useFileSizeOrZero(repoPath, target.originalPath, target.originalRef);
  const modifiedSize = useFileSizeOrZero(repoPath, target.modifiedPath, target.modifiedRef);
  const loading = originalSize.isLoading || modifiedSize.isLoading;
  const failed = originalSize.isError || modifiedSize.isError;
  const warningKey = JSON.stringify([
    target.originalPath,
    target.originalRef,
    originalSize.data,
    target.modifiedPath,
    target.modifiedRef,
    modifiedSize.data,
    thresholdMiB,
  ]);
  const warn = [originalSize.data, modifiedSize.data].some(
    (size) => typeof size === "number" && shouldWarnBeforeOpeningLargeFile(size, thresholdMiB),
  );

  if (loading) {
    return <div className="flex flex-1 items-center justify-center text-xs opacity-60">{tr("browseTextViewer.checkingSize")}</div>;
  }
  if (failed) {
    return (
      <div className="flex flex-1 items-center justify-center p-4 text-xs text-error">
        {tr("spreadsheetDiffView.couldNotOpenExcelDiffSafely")}
      </div>
    );
  }
  if (warn && approvedKey !== warningKey) {
    const sizes = [originalSize.data, modifiedSize.data]
      .filter((size): size is number => typeof size === "number" && size > 0)
      .map((size) => `${(size / 1024 / 1024).toFixed(1)} MiB`)
      .join(" / ");
    return (
      <div className="flex flex-1 items-center justify-center p-4">
        <div className="flex max-w-md flex-col gap-3 rounded-md border border-warning/50 bg-warning/10 p-4 text-sm">
          <p className="font-semibold">{tr("spreadsheetDiffView.openALargeExcelDiff")}</p>
          <p className="text-xs opacity-70">
            {tr("spreadsheetDiffView.sizeWarning", sizes, thresholdMiB)}
          </p>
          <button
            type="button"
            className="btn btn-sm btn-primary self-end"
            onClick={() => setApprovedKey(warningKey)}
          >
            {tr("browseViewer.openInInternalViewer")}
          </button>
        </div>
      </div>
    );
  }
  return <LoadedOoxmlSpreadsheetDiffView target={target} repoPath={repoPath} />;
}

function LoadedOoxmlSpreadsheetDiffView({
  target,
  repoPath,
}: {
  target: DiffTarget;
  repoPath: string | null;
}) {
  const original = useSpreadsheetModelOrEmpty(repoPath, target.originalPath, target.originalRef);
  const modified = useSpreadsheetModelOrEmpty(repoPath, target.modifiedPath, target.modifiedRef);
  return <SpreadsheetViewerBody target={target} original={original} modified={modified} />;
}

/**
 * .csv/.tsv: バックエンドを呼ばず、useFileContentOrEmpty で取得した本文テキストを
 * delimiter（tsv→タブ / csv→カンマ）でパースして単一シートモデルに変換する。
 * ref === null（追加/削除側）は useFileContentOrEmpty が空 FileContent を返し、それを
 * パースすると空の単一シートになる → 行 LCS で全追加/全削除として表示される。
 * 旧/新とも同じシート名を使い、シートタブ union が 1 タブに揃うようにする。
 */
function DelimitedDiffView({ target, delimiter }: { target: DiffTarget; delimiter: Delimiter }) {
  const repoPath = useAppStore((s) => s.repoPath);
  const sheetName = useMemo(() => baseName(target.path), [target.path]);

  const originalText = useFileContentOrEmpty(repoPath, target.originalPath, target.originalRef);
  const modifiedText = useFileContentOrEmpty(repoPath, target.modifiedPath, target.modifiedRef);

  const original = useMemo(
    () => textToModelResult(originalText, delimiter, sheetName),
    [originalText.data, originalText.isError, delimiter, sheetName],
  );
  const modified = useMemo(
    () => textToModelResult(modifiedText, delimiter, sheetName),
    [modifiedText.data, modifiedText.isError, delimiter, sheetName],
  );

  return <SpreadsheetViewerBody target={target} original={original} modified={modified} />;
}

type ViewMode = "text" | "grid";

interface SheetTab {
  name: string;
  changed: boolean;
}

/**
 * スプレッドシートの共通描画本体。差分・閲覧とも [テキスト | グリッド] を切り替えられる。
 * モデルの取得経路（OOXML バックエンド or csv/tsv 本文パース）はラッパー側が担い、ここは
 * 受け取った original/modified の SpreadsheetModelResult をそのまま扱う。
 * - グリッド (P1・既定): 選択シートの old/new を diffSheets して仮想化グリッドで描画。
 *   セル単位の色分け + 数式変更マーカーで、TSV では見えない差分（数式のみ変更など）も拾う。
 * - テキスト (P0): 各シートを TSV 化し、差分時は diff、閲覧時は read-only で Monaco に流す。
 * シート切替はタブ帯（横スクロール）＋左端のプルダウン（14 シートでも即ジャンプ）。
 * browse では変更フィルター・変更マーカー・未変更行折りたたみを無効にする。
 */
export type SpreadsheetViewerMode = "diff" | "browse";

export function SpreadsheetViewerBody({
  target,
  original,
  modified,
  viewerMode = "diff",
  onExpand,
}: {
  target: DiffTarget;
  original: SpreadsheetModelResult;
  modified: SpreadsheetModelResult;
  viewerMode?: SpreadsheetViewerMode;
  onExpand?: () => void;
}) {
  const browsing = viewerMode === "browse";
  const diffViewMode = useAppStore((s) => s.diffViewMode);
  const ignoreWhitespace = useAppStore((s) => s.ignoreWhitespace);
  const diffContentMode = useAppStore((s) => s.diffContentMode);

  const [mode, setMode] = useState<ViewMode>("grid");

  // シート名の和集合。元の順序を優先し、新規側にしか無いシートは末尾に追加する。
  // 変更判定は diffSheets（値 + 数式）で行う（TSV 比較より正確＝数式のみ変更も検出）。
  const sheetTabs: SheetTab[] = useMemo(() => {
    const oldSheets = original.data?.sheets ?? [];
    const newSheets = modified.data?.sheets ?? [];
    const order: string[] = [];
    for (const s of oldSheets) if (!order.includes(s.name)) order.push(s.name);
    for (const s of newSheets) if (!order.includes(s.name)) order.push(s.name);
    return order.map((name) => {
      if (browsing) return { name, changed: false };
      const o = oldSheets.find((s) => s.name === name);
      const n = newSheets.find((s) => s.name === name);
      return { name, changed: diffSheets(o, n).changed };
    });
  }, [browsing, original.data, modified.data]);

  const [selected, setSelected] = useState<string | null>(null);
  // マクロタブが選択されているか（true の間はシート/グリッド系を隠して MacroDiffView を出す）。
  const [activeMacros, setActiveMacros] = useState(false);
  // シートタブ帯の [変更のみ|全部] フィルタ（既定は変更のみ）。[差分|全文] トグルとは別軸。
  const [sheetTabFilter, setSheetTabFilter] = useState<SheetTabFilterMode>(() =>
    browsing ? "all" : "changed",
  );
  const visibleSheetTabs = useMemo(
    () => (browsing ? sheetTabs : filterSheetTabs(sheetTabs, sheetTabFilter)),
    [browsing, sheetTabs, sheetTabFilter],
  );

  // ── マクロ: 両モデルの macros 和集合と変更有無 ──
  const hasMacros =
    (original.data?.macros?.length ?? 0) > 0 || (modified.data?.macros?.length ?? 0) > 0;
  const macrosChanged = useMemo(() => {
    const o = original.data?.macros ?? [];
    const n = modified.data?.macros ?? [];
    const names = new Set([...o.map((m) => m.name), ...n.map((m) => m.name)]);
    for (const name of names) {
      const om = o.find((m) => m.name === name);
      const nm = n.find((m) => m.name === name);
      if ((om?.source ?? "") !== (nm?.source ?? "")) return true;
    }
    return false;
  }, [original.data, modified.data]);

  // 選択シートが未設定 or 消えたら、変更のある最初のシート（無ければ先頭）を既定選択に。
  useEffect(() => {
    if (selected && sheetTabs.some((t) => t.name === selected)) return;
    const firstChanged = sheetTabs.find((t) => t.changed);
    setSelected(firstChanged?.name ?? sheetTabs[0]?.name ?? null);
  }, [sheetTabs, selected]);

  // シートが1枚も無く（＝グリッド/TSV が出せない）マクロだけあるブックは、マクロを既定表示に。
  useEffect(() => {
    if (sheetTabs.length === 0 && hasMacros) setActiveMacros(true);
  }, [sheetTabs.length, hasMacros]);

  // 「変更のみ」フィルタで選択中シートが隠れたら、変更のある最初のシートへ切り替える
  // （変更のあるシートが無ければ選択はそのまま＝グリッド自体は表示を保つ）。
  useEffect(() => {
    if (browsing || sheetTabFilter !== "changed" || !selected) return;
    if (visibleSheetTabs.some((t) => t.name === selected)) return;
    const firstChanged = sheetTabs.find((t) => t.changed);
    if (firstChanged) setSelected(firstChanged.name);
  }, [browsing, sheetTabFilter, visibleSheetTabs, sheetTabs, selected]);

  // ── グリッド用: 選択シートの差分 ──
  const gridDiff = useMemo(() => {
    if (!selected) return null;
    const oldSheet = original.data?.sheets.find((s) => s.name === selected);
    const newSheet = modified.data?.sheets.find((s) => s.name === selected);
    return diffSheets(oldSheet, newSheet);
  }, [selected, original.data, modified.data]);

  // ── オーバーレイ用: アクティブシートの drawings（旧/新それぞれ自モデルの sheetIndex で絞る） ──
  const oldDrawings = useMemo(() => {
    if (!selected) return [];
    const idx = original.data?.sheets.find((s) => s.name === selected)?.index;
    if (idx == null) return [];
    return (original.data?.drawings ?? []).filter((d) => d.sheetIndex === idx);
  }, [selected, original.data]);
  const newDrawings = useMemo(() => {
    if (!selected) return [];
    const idx = modified.data?.sheets.find((s) => s.name === selected)?.index;
    if (idx == null) return [];
    return (modified.data?.drawings ?? []).filter((d) => d.sheetIndex === idx);
  }, [selected, modified.data]);

  // 図形の大きさを Excel 実寸で描くための行高・列幅。新側の寸法を基準にし、
  // 新側に無い（削除された）シートは旧側にフォールバックする。
  const activeSheetGeometry = useMemo(() => {
    if (!selected) return undefined;
    const newSheet = modified.data?.sheets.find((s) => s.name === selected);
    if (newSheet?.geometry) return newSheet.geometry;
    return original.data?.sheets.find((s) => s.name === selected)?.geometry;
  }, [selected, modified.data, original.data]);

  // ── テキスト用: Monaco サーフェス（テキストモードのときだけ生成・破棄） ──
  const containerRef = useRef<HTMLDivElement | null>(null);
  const surfaceRef = useRef<MonacoDiffSurface | null>(null);

  useEffect(() => {
    if (mode !== "text" || activeMacros) return;
    const surface = new MonacoDiffSurface();
    surfaceRef.current = surface;
    if (containerRef.current) surface.mount(containerRef.current);
    return () => {
      surface.dispose();
      surfaceRef.current = null;
    };
  }, [mode, activeMacros]);

  useEffect(() => {
    surfaceRef.current?.setSideBySide(diffViewMode === "sideBySide");
  }, [diffViewMode, mode, activeMacros]);

  useEffect(() => {
    if (mode !== "text" || activeMacros) return;
    const surface = surfaceRef.current;
    if (!surface) return;

    if (original.isError || modified.isError) {
      surface.showEmpty(tr("spreadsheetDiffView.failedToRetrieveSheet", target.path));
      return;
    }
    if (!original.data || !modified.data) {
      surface.showEmpty(tr("app.loading"));
      return;
    }
    if (!selected) {
      surface.showEmpty(tr("app.loading"));
      return;
    }

    const oldSheet = original.data.sheets.find((s) => s.name === selected);
    const newSheet = modified.data.sheets.find((s) => s.name === selected);

    const mkFC = (text: string): FileContent => ({
      path: `${target.path}#${selected}`,
      text,
      encoding: "utf-8",
      isBinary: false,
      omitted: false,
    });

    if (browsing) {
      surface.showFile(mkFC(sheetToTsv(newSheet ?? oldSheet)), {
        readOnly: true,
        languageId: "plaintext",
      });
    } else {
      surface.showDiff(mkFC(sheetToTsv(oldSheet)), mkFC(sheetToTsv(newSheet)), {
        ignoreTrimWhitespace: ignoreWhitespace,
        hideUnchangedRegions: diffContentMode === "diff",
      });
    }
  }, [
    mode,
    activeMacros,
    selected,
    original.data,
    original.isError,
    modified.data,
    modified.isError,
    ignoreWhitespace,
    diffContentMode,
    browsing,
    target.path,
  ]);

  const sheetCount = Math.max(original.data?.sheets.length ?? 0, modified.data?.sheets.length ?? 0);

  // ── 状態別のメッセージ（両モード共通の早期表示） ──
  const bothUnsupported =
    original.data?.unsupported === true && modified.data?.unsupported === true;
  const notice =
    original.isError || modified.isError
      ? null // エラーは下のバナーで出す
      : !original.data || !modified.data
        ? tr("app.loading")
        : bothUnsupported
          ? tr("spreadsheetDiffView.thisFileCouldNotBeRead")
          : sheetTabs.length === 0
            ? browsing
              ? tr("spreadsheetDiffView.noSheets")
              : tr("spreadsheetDiffView.thereAreNoSheetsWithChanges")
            : null;

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {(original.isError || modified.isError) && (
        <p className="px-2 py-1 text-xs text-error">{tr("spreadsheetDiffView.failedToRetrieveSheets")}</p>
      )}

      {/* ── ヘッダ: シート数・表示モードトグル（ファイル名は上位の diff ツールバーに既出のため出さない） ── */}
      <div className="flex items-center justify-end gap-2 border-b border-base-300 px-2 py-1 text-xs">
        <div className="flex shrink-0 items-center gap-2">
          <span className="opacity-70">{sheetCount} {tr("spreadsheetDiffView.sheets")}</span>
          {/* グリッド系トグルは常設（位置固定）。マクロ表示中はシートに無関係なので無効化して
              グレーアウトするだけ＝ボタンが消えて配置が跳ねるのを防ぐ。 */}
          <div className="join">
            <button
              type="button"
              aria-pressed={mode === "text"}
              disabled={activeMacros}
              className={`join-item btn btn-xs ${mode === "text" ? "btn-primary" : "btn-ghost border border-base-300"}`}
              onClick={() => setMode("text")}
            >
              TSV
            </button>
            <button
              type="button"
              aria-pressed={mode === "grid"}
              disabled={activeMacros}
              className={`join-item btn btn-xs ${mode === "grid" ? "btn-primary" : "btn-ghost border border-base-300"}`}
              onClick={() => setMode("grid")}
            >
              {tr("spreadsheetDiffView.grid")}
            </button>
          </div>
        </div>
        {onExpand && (
          <button
            type="button"
            className="btn btn-xs btn-ghost shrink-0 border border-base-300"
            title={tr("spreadsheetDiffView.zoomedView")}
            onClick={onExpand}
          >
            {tr("monacoDiffView.zoomIn")}
          </button>
        )}
      </div>

      {/* ── シート/マクロ選択: 左端の小さなアイコンメニュー + 横スクロールするタブ帯 ── */}
      {(sheetTabs.length > 0 || hasMacros) && (
        <div className="flex items-center gap-1 border-b border-base-300 px-1 py-1">
          <div className="dropdown dropdown-start shrink-0">
            <div
              tabIndex={0}
              role="button"
              aria-label={tr("spreadsheetDiffView.sheetList")}
              title={tr("spreadsheetDiffView.sheetList")}
              className="btn btn-square btn-ghost btn-sm border border-base-300 text-base"
            >
              ☰
            </div>
            <ul
              tabIndex={0}
              className="menu dropdown-content menu-xs z-30 mt-1 max-h-72 w-52 flex-nowrap overflow-y-auto rounded-box border border-base-300 bg-base-100 p-1 shadow"
            >
              {visibleSheetTabs.map((t) => (
                <li key={t.name}>
                  <button
                    type="button"
                    className={!activeMacros && selected === t.name ? "active" : ""}
                    onClick={() => {
                      setSelected(t.name);
                      setActiveMacros(false);
                      // フォーカスを外して dropdown を閉じる（DaisyUI は focus で開閉）。
                      (document.activeElement as HTMLElement | null)?.blur();
                    }}
                  >
                    {!browsing && t.changed && <span className="text-warning">●</span>}
                    <span className="truncate">{t.name}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>

          {/* シートタブ帯の [変更のみ|全部] フィルタ（既定 変更のみ）。[差分|全文] トグルとは別軸。
              シート用コントロールなのでマクロ表示中は無効化（グレーアウト）するだけにして、
              位置スロットは常設のまま＝右隣の {} トグルやタブ帯が跳ねないようにする。 */}
          {!browsing && sheetTabs.length > 0 && (
            <div className="join shrink-0">
              <button
                type="button"
                aria-pressed={sheetTabFilter === "changed"}
                disabled={activeMacros}
                className={`join-item btn btn-xs ${sheetTabFilter === "changed" ? "btn-primary" : "btn-ghost border border-base-300"}`}
                onClick={() => setSheetTabFilter("changed")}
              >
                {tr("macroDiffView.changesOnly")}
              </button>
              <button
                type="button"
                aria-pressed={sheetTabFilter === "all"}
                disabled={activeMacros}
                className={`join-item btn btn-xs ${sheetTabFilter === "all" ? "btn-primary" : "btn-ghost border border-base-300"}`}
                onClick={() => setSheetTabFilter("all")}
              >
                {tr("macroDiffView.all")}
              </button>
            </div>
          )}

          {/* マクロ ON/OFF トグル（☰ の右隣。macros があるときだけ表示）。 */}
          {hasMacros && (
            <button
              type="button"
              aria-pressed={activeMacros}
              title={tr("spreadsheetDiffView.vbaMacro")}
              className={`btn btn-square btn-sm shrink-0 font-mono ${activeMacros ? "btn-primary" : "btn-ghost border border-base-300"}`}
              onClick={() => setActiveMacros((v) => !v)}
            >
              {!browsing && macrosChanged && <span className="mr-0.5 text-warning">●</span>}
              {"{}"}
            </button>
          )}

          <div role="tablist" className="tabs tabs-box flex-nowrap overflow-x-auto">
            {!browsing && visibleSheetTabs.length === 0 && sheetTabs.length > 0 && (
              <span className="px-2 py-1 text-xs opacity-50">{tr("spreadsheetDiffView.noSheetsWithChanges")}</span>
            )}
            {visibleSheetTabs.map((t) => (
              <button
                key={t.name}
                type="button"
                role="tab"
                className={`tab tab-sm whitespace-nowrap ${!activeMacros && selected === t.name ? "tab-active" : ""}`}
                onClick={() => {
                  setSelected(t.name);
                  setActiveMacros(false);
                }}
              >
                {!browsing && t.changed ? "● " : ""}
                {t.name}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* ── 本体 ── */}
      {activeMacros ? (
        <MacroDiffView
          oldMacros={original.data?.macros ?? []}
          newMacros={modified.data?.macros ?? []}
          mode={viewerMode}
        />
      ) : notice ? (
        <div className="flex flex-1 items-center justify-center p-4 text-xs opacity-70">{notice}</div>
      ) : mode === "grid" ? (
        gridDiff ? (
          <SpreadsheetGridView
            key={selected ?? ""}
            diff={gridDiff}
            sheetName={selected ?? undefined}
            oldDrawings={oldDrawings}
            newDrawings={newDrawings}
            partPath={target.path}
            oldRef={target.originalRef}
            newRef={target.modifiedRef}
            initialCollapse={!browsing}
            contentOnly={browsing}
            sheetGeometry={activeSheetGeometry}
          />
        ) : (
          <div className="flex flex-1 items-center justify-center p-4 text-xs opacity-70">
            {tr("app.loading")}
          </div>
        )
      ) : (
        <div ref={containerRef} className="relative min-h-0 flex-1" />
      )}
    </div>
  );
}
