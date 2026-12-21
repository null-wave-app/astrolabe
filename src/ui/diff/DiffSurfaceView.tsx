import { tr } from "../../lib/i18n";
import { DiffSlot } from "../plugins/ViewerSlot";
import { focusWhenPreviewIsActive } from "../hooks/useWorkspaceFocus";
import { useCallback, useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";

import { workspace } from "../../services";
import type { ContentRef, DiffHunk, FileContent } from "../../domain/diff";
import { MonacoDiffSurface } from "../../surfaces/MonacoDiffSurface";
import { useAppStore } from "../../store/app";
import { emptyFileContent, type DiffTarget } from "./diffTarget";
import { routeDiffPath } from "./diffRouting";
import { HtmlPreviewView } from "./HtmlPreviewView";
import { HunkStagingPanel, type HunkGutterInfo } from "./HunkStagingPanel";
import { resolveOverrideLanguage } from "./LanguagePicker";
import { MarkdownDiffView } from "./MarkdownDiffView";
import { PsdDiffView } from "./PsdDiffView";
import { MediaDiffView } from "./MediaDiffView";
import { SpreadsheetDiffView } from "./SpreadsheetDiffView";

/** ref === null の側は synthetic な空ファイルを即座に返す（バックエンド呼び出し不要）。
 * MarkdownDiffView / HtmlPreviewView からも使う共通ヘルパーなので export する。 */
export function useFileContentOrEmpty(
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
 * 差分ペインのルーター。対象ファイルが画像/動画なら Monaco ではなく MediaDiffView を
 * マウントする。media⇄text の切り替えはコンポーネントごと差し替わる（TextDiffSurface が
 * アンマウント→Monaco を dispose、Media 側は key でファイルごとに作り直す）ので、
 * stale な Monaco / 画像は残らない。DiffToolbar は上位（MonacoDiffView）にあるため
 * ここでは触らない＝media でも表示は保たれる（トグルが効かないだけ）。
 */
export function DiffSurfaceView({ target }: { target: DiffTarget | null }) {
  if (!target) return <TextDiffSurfaceView target={null} />;
  return <DiffSlot target={target}><BuiltinDiff target={target} /></DiffSlot>;
}

function BuiltinDiff({ target }: { target: DiffTarget }) {
  const route = routeDiffPath(target.path);

  if (target && route === "psd") return <PsdDiffView target={target} />;
  if (target && route === "spreadsheet") {
    return <SpreadsheetDiffView key={target.path} target={target} />;
  }
  if (target && route === "media") {
    return (
      <MediaDiffView
        key={target.path}
        path={target.path}
        originalRef={target.originalRef}
        originalPath={target.originalPath}
        modifiedRef={target.modifiedRef}
        modifiedPath={target.modifiedPath}
      />
    );
  }
  // Monaco のテキスト diff にかける前に Markdown/HTML を横取りする。どちらも既定は
  // 「差分」タブ（= 従来通りの Monaco テキスト diff）なので、対応拡張子が増えても
  // 既存の見え方はトグルを押すまで変わらない（回帰なし）。
  if (target && route === "markdown") {
    return <MarkdownDiffView key={target.path} target={target} />;
  }
  if (target && route === "html") {
    return <HtmlPreviewView key={target.path} target={target} />;
  }
  return <TextDiffSurfaceView target={target} />;
}

/**
 * 単一の MonacoDiffSurface をマウントし、target の original/modified を流し込む。
 * diffViewMode / ignoreWhitespace はストアから読むので、ペインでもモーダルでも
 * 同じトグルが効く（各インスタンスが自分の editor に反映する）。
 * マウント時に surface を作り、アンマウント時に dispose する（モーダルは開閉で使い捨て）。
 */
export function TextDiffSurfaceView({ target }: { target: DiffTarget | null }) {
  const repoPath = useAppStore((s) => s.repoPath);
  const diffViewMode = useAppStore((s) => s.diffViewMode);
  const ignoreWhitespace = useAppStore((s) => s.ignoreWhitespace);
  const diffContentMode = useAppStore((s) => s.diffContentMode);
  const diffLanguage = useAppStore((s) => s.diffLanguage);

  const original = useFileContentOrEmpty(repoPath, target?.originalPath, target?.originalRef);
  const modified = useFileContentOrEmpty(repoPath, target?.modifiedPath, target?.modifiedRef);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const surfaceRef = useRef<MonacoDiffSurface | null>(null);
  // HunkStagingPanel が通知する「行 → hunk ステージ操作」の最新値。glyph クリック時に読む。
  const gutterRef = useRef<HunkGutterInfo | null>(null);

  // 現在の gutter マーカーを Monaco の glyph margin に反映する。showDiff で model を
  // 張り替えるたび / パネルからマーカーが更新されるたびに呼ぶ。
  const applyGlyphs = useCallback(() => {
    const surface = surfaceRef.current;
    if (!surface) return;
    const info = gutterRef.current;
    surface.setHunkGlyphs(info ? info.markers.map((m) => m.line) : []);
  }, []);

  const handleGutterChange = useCallback(
    (info: HunkGutterInfo | null) => {
      gutterRef.current = info;
      applyGlyphs();
    },
    [applyGlyphs],
  );

  useEffect(() => {
    const surface = new MonacoDiffSurface();
    surfaceRef.current = surface;
    if (containerRef.current) surface.mount(containerRef.current);
    // glyph（各 hunk 先頭の "+" マーカー）のクリック → 対応 hunk のステージ/アンステージ。
    // クリック時に最新の gutterRef を引いて、クリック行に一致するマーカーの run() を呼ぶ。
    surface.onGlyphClick((line) => {
      const marker = gutterRef.current?.markers.find((m) => m.line === line);
      marker?.run();
    });
    return () => {
      surface.dispose();
      surfaceRef.current = null;
    };
  }, []);

  useEffect(() => {
    surfaceRef.current?.setSideBySide(diffViewMode === "sideBySide");
  }, [diffViewMode]);

  // データ / whitespace 設定 / 表示モード（差分 or 全文）が変わったら再描画する。
  // 両モードとも showDiff() を呼ぶ（表示しているのは常に diff）。違いは
  // hideUnchangedRegions の有無だけ: 差分 = 折りたたみ（hunk 表示）、
  // 全文 = 折りたたまずに全展開（diff ハイライトは付いたまま）。
  // より細かい hunk 単位ステージング（git add -p 相当）は HunkStagingPanel で提供する
  // （下の JSX 参照）。ファイル全体の Stage/Unstage/Discard は引き続き StagingView の
  // ファイル行から行える（この機能はその上に乗る追加の粒度であり、置き換えではない）。
  useEffect(() => {
    const surface = surfaceRef.current;
    if (!surface) return;

    // 選択が無効・取得失敗・未選択・読み込み中は、直前のファイルの差分を残さず
    // 現在の選択状態（プレースホルダ）に張り替える。これをしないと、例えば
    // ディレクトリ行をクリックして差分取得に失敗したとき、前に選んでいたファイルの
    // 差分が Monaco に居座り続ける（stale 表示）。
    if (!target) {
      surface.showEmpty(tr("diffSurfaceView.selectAFile"));
      return;
    }
    if (original.isError || modified.isError) {
      surface.showEmpty(tr("diffSurfaceView.couldNotDisplayDiff", target.path));
      return;
    }
    if (!original.data || !modified.data) {
      surface.showEmpty(tr("app.loading"));
      return;
    }

    surface.showDiff(original.data, modified.data, {
      ignoreTrimWhitespace: ignoreWhitespace,
      hideUnchangedRegions: diffContentMode === "diff",
      languageId: resolveOverrideLanguage(diffLanguage),
    });
    // showDiff は model を張り替えてデコレーションを落とすので、glyph マーカーを貼り直す。
    applyGlyphs();
    focusWhenPreviewIsActive(containerRef.current, () => surface.focus());
  }, [
    target,
    original.data,
    original.isError,
    modified.data,
    modified.isError,
    ignoreWhitespace,
    diffContentMode,
    diffLanguage,
    applyGlyphs,
  ]);

  const editorReady = Boolean(target && original.data && modified.data &&
    !original.data.isBinary && !modified.data.isBinary && !original.data.omitted && !modified.data.omitted);
  const revealHunk = (hunk: DiffHunk) => {
    surfaceRef.current?.revealModifiedLine(hunk.newStart);
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {(original.isError || modified.isError) && (
        <p className="px-2 py-1 text-xs text-error">{tr("fileHistoryModal.failedToRetrieveDiff")}</p>
      )}
      <HunkStagingPanel
        path={target?.path}
        onRevealHunk={revealHunk}
        onHunkGutterChange={handleGutterChange}
      />
      <div
        ref={containerRef}
        tabIndex={editorReady ? -1 : undefined}
        data-workspace-entry={editorReady ? "preferred" : undefined}
        onFocus={(event) => {
          if (event.target === event.currentTarget) surfaceRef.current?.focus();
        }}
        className="relative min-h-0 flex-1"
      />
    </div>
  );
}
