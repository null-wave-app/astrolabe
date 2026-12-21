import { tr } from "../../lib/i18n";
import { DiffSlot } from "../plugins/ViewerSlot";
import { useCallback, useEffect, useRef, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";

import { workspace } from "../../services";
import type { ContentRef, FileContent } from "../../domain/diff";
import { MonacoDiffSurface } from "../../surfaces/MonacoDiffSurface";
import { useAppStore } from "../../store/app";
import { buildBranchDiffTarget, emptyFileContent, type DiffTarget } from "./diffTarget";
import { routeDiffPath } from "./diffRouting";
import { HtmlPreviewView } from "./HtmlPreviewView";
import { MarkdownDiffView } from "./MarkdownDiffView";
import { PsdDiffView } from "./PsdDiffView";
import { MediaDiffView } from "./MediaDiffView";
import { SpreadsheetDiffView } from "./SpreadsheetDiffView";

// buildBranchDiffTarget は Monaco 非依存の純関数として diffTarget.ts に置き、テストが
// このモジュール（monaco-editor を巻き込む）を import せず単体で叩けるようにしている。
// 既存の import 経路（"./BranchDiffSurface" から取る呼び出し側）互換のため再エクスポートする。
export { buildBranchDiffTarget };

/**
 * ブランチ差分ビューアー専用の Monaco 差分サーフェス。
 *
 * DiffSurfaceView とほぼ同じ「マウント時に MonacoDiffSurface を生成し、original/modified の
 * 全文を流し込む」仕組みだが、DiffSurfaceView が内包する HunkStagingPanel は含めない。
 * HunkStagingPanel は作業ツリー（staged/unstaged）向けで、グローバルな selectedFileSource を
 * 見て動くため、コミット間（ブランチ間）差分にそのまま流用するとステージング UI が誤って
 * 出てしまう。そのためここでは表示専用の薄いラッパーとして切り出している。
 *
 * diffViewMode / ignoreWhitespace / diffContentMode はストアから読むので、共有の
 * <DiffToolbar/> のトグルがそのまま効く（各インスタンスが自分の editor に反映する）。
 */

/** ref === null の側は synthetic な空ファイルを即座に返す（追加/削除ファイルの片側）。 */
function useFileContentOrEmpty(
  repoPath: string | null,
  path: string | undefined,
  ref: ContentRef | null | undefined,
) {
  const enabled = Boolean(repoPath && path && ref);
  const query = useQuery({
    queryKey: ["fileContent", repoPath, path, ref],
    queryFn: () => workspace.fileContent(path as string, ref as ContentRef),
    enabled,
  });

  if (!path) return { data: undefined as FileContent | undefined, isError: false };
  if (!ref) return { data: emptyFileContent(path), isError: false };
  return { data: query.data, isError: query.isError };
}

/**
 * autoHeight（「一致ファイル全部」の縦積み）では親が高さ auto なので、内部で flex-1 を使う
 * ビューア（Excel/画像・動画/Markdown・HTML プレビュー）には明示的な高さを与える。Monaco
 * だけは自前の autoHeight（content 高さぴったり）に対応しているので、この包み直しは不要
 * （MonacoBranchDiffSurface 側で完結する）。
 */
function autoHeightWrap(autoHeight: boolean | undefined, children: ReactNode) {
  return (
    <div
      className={autoHeight ? "flex min-w-0 flex-col" : "flex min-h-0 min-w-0 flex-1 flex-col"}
      style={autoHeight ? { height: "70vh" } : undefined}
    >
      {children}
    </div>
  );
}

/**
 * ブランチ差分/ファイル履歴の差分サーフェスの入口（ルーター）。
 *
 * DiffSurfaceView（メイン差分ペイン）と同じ routeDiffPath() を共有して使うことで、
 * 「対応拡張子のはずなのにブランチ差分/履歴でだけ Monaco の isBinary フォールバック
 * （バイナリファイルのため表示できません）に落ちる」drift を構造的に防ぐ。
 * .xlsx/.xlsm → SpreadsheetDiffView、画像/動画 → MediaDiffView、.md/.markdown →
 * MarkdownDiffView、.html/.htm → HtmlPreviewView、それ以外 → Monaco（MonacoBranchDiffSurface）。
 *
 * MarkdownDiffView / HtmlPreviewView の [Text] タブには、作業ツリー専用の HunkStagingPanel を
 * 含む TextDiffSurfaceView ではなく、HunkStagingPanel を含まない MonacoBranchDiffSurface を
 * textSurface として渡す（コミット間差分にステージング UI を出さないため。DiffSurfaceView
 * との違いはここだけ）。autoHeight が変わらない限り同一関数参照を保つよう useCallback で
 * 束ねてあり、余計な再マウント（Monaco の作り直し）を避ける。
 *
 * フックはこの関数の分岐より前に呼ぶ（useCallback を先頭で無条件に呼ぶ）ので、
 * 分岐で早期 return しても hooks 規約に反しない（Monaco 版は MonacoBranchDiffSurface に
 * 切り出し、各々が自分のフックを持つ）。
 */
export function BranchDiffSurface({
  target,
  autoHeight,
}: {
  target: DiffTarget | null;
  autoHeight?: boolean;
}) {
  if (!target) return <MonacoBranchDiffSurface target={null} autoHeight={autoHeight} />;
  return <DiffSlot target={target} autoHeight={autoHeight}>
    <BuiltinBranchDiff target={target} autoHeight={autoHeight} />
  </DiffSlot>;
}

function BuiltinBranchDiff({ target, autoHeight }: { target: DiffTarget; autoHeight?: boolean }) {
  const textSurface = useCallback(
    (props: { target: DiffTarget | null }) => (
      <MonacoBranchDiffSurface target={props.target} autoHeight={autoHeight} />
    ),
    [autoHeight],
  );

  const route = target ? routeDiffPath(target.path) : null;

  if (target && route === "psd") {
    return autoHeightWrap(autoHeight, <PsdDiffView key={target.path} target={target} />);
  }
  if (target && route === "spreadsheet") {
    return autoHeightWrap(autoHeight, <SpreadsheetDiffView key={target.path} target={target} />);
  }
  if (target && route === "media") {
    return autoHeightWrap(
      autoHeight,
      <MediaDiffView
        key={target.path}
        path={target.path}
        originalRef={target.originalRef}
        originalPath={target.originalPath}
        modifiedRef={target.modifiedRef}
        modifiedPath={target.modifiedPath}
      />,
    );
  }
  if (target && route === "markdown") {
    return autoHeightWrap(
      autoHeight,
      <MarkdownDiffView key={target.path} target={target} TextSurface={textSurface} />,
    );
  }
  if (target && route === "html") {
    return autoHeightWrap(
      autoHeight,
      <HtmlPreviewView key={target.path} target={target} TextSurface={textSurface} />,
    );
  }
  return <MonacoBranchDiffSurface target={target} autoHeight={autoHeight} />;
}

/**
 * @param autoHeight オプトイン。true にすると Monaco の content 高さに合わせて
 *   ラッパー要素の高さを `min(contentHeight, 0.7*innerHeight)` に設定する
 *   （「一致ファイル全部」の縦積み用）。content ≤ max のときは内部スクロールが無く
 *   wheel がそのまま親へ抜け、max 超のときは内部でスクロールし端で親へ解放する
 *   （MonacoDiffSurface 側の scrollbar.alwaysConsumeMouseWheel:false による）。
 *   既定（未指定）は従来どおり親の 100% 高さを埋める（「選択ファイルのみ」用）。
 */
function MonacoBranchDiffSurface({
  target,
  autoHeight,
}: {
  target: DiffTarget | null;
  autoHeight?: boolean;
}) {
  const repoPath = useAppStore((s) => s.repoPath);
  const diffViewMode = useAppStore((s) => s.diffViewMode);
  const ignoreWhitespace = useAppStore((s) => s.ignoreWhitespace);
  const diffContentMode = useAppStore((s) => s.diffContentMode);

  const original = useFileContentOrEmpty(repoPath, target?.originalPath, target?.originalRef);
  const modified = useFileContentOrEmpty(repoPath, target?.modifiedPath, target?.modifiedRef);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const surfaceRef = useRef<MonacoDiffSurface | null>(null);

  // autoHeight: content 高さに合わせてラッパー（containerRef）の高さを px 指定する。
  // max は 0.7*innerHeight。content がこれ以下なら内部スクロール無し→wheel が親へ抜ける。
  const applyAutoHeight = useCallback(() => {
    if (!autoHeight) return;
    const surface = surfaceRef.current;
    const el = containerRef.current;
    if (!surface || !el) return;
    const maxPx = Math.round(window.innerHeight * 0.7);
    const h = Math.min(surface.getContentHeight(), maxPx);
    if (h > 0) el.style.height = `${h}px`;
  }, [autoHeight]);

  useEffect(() => {
    const surface = new MonacoDiffSurface();
    surfaceRef.current = surface;
    if (containerRef.current) surface.mount(containerRef.current);
    return () => {
      surface.dispose();
      surfaceRef.current = null;
    };
  }, []);

  useEffect(() => {
    surfaceRef.current?.setSideBySide(diffViewMode === "sideBySide");
  }, [diffViewMode]);

  useEffect(() => {
    const surface = surfaceRef.current;
    if (!surface) return;
    if (!original.data || !modified.data) return;
    surface.showDiff(original.data, modified.data, {
      ignoreTrimWhitespace: ignoreWhitespace,
      hideUnchangedRegions: diffContentMode === "diff",
      autoHeight,
    });
    if (!autoHeight) return;
    // showDiff で diff editor が生成された後に高さ確定 + content サイズ変化を購読する。
    applyAutoHeight();
    const sub = surface.onContentSizeChange(applyAutoHeight);
    return () => sub.dispose();
  }, [original.data, modified.data, ignoreWhitespace, diffContentMode, autoHeight, applyAutoHeight]);

  return (
    <div className={autoHeight ? "flex min-w-0 flex-col" : "flex min-h-0 min-w-0 flex-1 flex-col"}>
      {(original.isError || modified.isError) && (
        <p className="px-2 py-1 text-xs text-error">{tr("fileHistoryModal.failedToRetrieveDiff")}</p>
      )}
      <div
        ref={containerRef}
        className={autoHeight ? "relative w-full" : "relative min-h-0 flex-1"}
      />
    </div>
  );
}
