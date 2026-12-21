import { tr } from "../../lib/i18n";
import { focusWhenPreviewIsActive } from "../hooks/useWorkspaceFocus";
import { useEffect, useImperativeHandle, useMemo, useRef, useState, type Ref } from "react";
import { useQuery } from "@tanstack/react-query";

import type { ISelection } from "monaco-editor";
import type { ContentRef } from "../../domain/diff";
import { breadcrumb } from "../../lib/breadcrumbs";
import { MonacoDiffSurface } from "../../surfaces/MonacoDiffSurface";
import { useAppStore } from "../../store/app";
import { LanguagePicker, SHOW_LANGUAGE_PICKER, resolveOverrideLanguage } from "../diff/LanguagePicker";
import { isMarkdownPath } from "../diff/diffRouting";
import { renderMarkdownBlock } from "../diff/MarkdownBlock";
import { splitMarkdownBlocks } from "../diff/markdownDiff";
import { browseQueryKey, gitBrowseFileSource, type BrowseFileSource } from "./browseFileSource";
import { useWorkspaceRoot } from "../../lib/workspaceKind";

/** 閲覧モードは常に作業ツリーの現物を読む。 */
const WORKDIR: ContentRef = { kind: "workdir" };

function resolveMarkdownLink(currentPath: string, href: string): string | null {
  const raw = href.trim();
  if (!raw || raw.startsWith("#") || /^[a-z][a-z\d+.-]*:/i.test(raw) || raw.startsWith("//")) return null;
  const pathPart = raw.split(/[?#]/, 1)[0];
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathPart).replace(/\\/g, "/");
  } catch {
    return null;
  }
  if (decoded.startsWith("/") || /[:\0]/.test(decoded)) return null;
  const base = currentPath.split("/").slice(0, -1);
  for (const segment of decoded.split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      if (base.length === 0) return null;
      base.pop();
    } else {
      base.push(segment);
    }
  }
  return base.join("/") || null;
}

function MarkdownPreview({ text, path, onSelectLink }: { text: string; path: string; onSelectLink: (path: string) => void }) {
  const blocks = useMemo(() => splitMarkdownBlocks(text), [text]);
  const resolveLink = (href: string) => {
    const target = resolveMarkdownLink(path, href);
    return target ? () => onSelectLink(target) : undefined;
  };
  if (blocks.length === 0) return <div className="flex min-h-0 flex-1 items-center justify-center p-4 text-xs opacity-70">{tr("browseTextViewer.noContent")}</div>;
  return (
    <article className="min-h-0 flex-1 overflow-auto p-4 text-sm leading-relaxed">
      {blocks.map((block, i) => renderMarkdownBlock(block, `block-${i}`, resolveLink))}
    </article>
  );
}

export interface BrowseTextViewerHandle {
  getSelection(): ISelection | null;
}

/**
 * 閲覧モードの読み取り専用テキストビューア。既存の差分用 Monaco サーフェス
 * （MonacoDiffSurface）の単一モデル表示（showFile）を再利用し、editableModified を
 * 使わない＝完全な read-only で表示する。言語は拡張子から自動判定（MonacoDiffSurface が
 * languageFromPath で解決）。
 * Markdown（.md/.markdown）は安全な構文プレビューを既定表示し、ソース表示へ切り替えて
 * Monaco の読み取り専用モデルを確認できる。ローカル Markdown リンクは Explorer の選択を
 * 更新し、外部 URL はアプリ内遷移を起こさない。
 *
 * バイナリ判定/サイズ上限（2MB）で中身が省略されたファイルは、自動では表示せず
 * 「それでもテキストとして開くか」を確認してから開く。バイナリ判定は拡張子や
 * .gitattributes ではなく**先頭バイトに NUL が含まれるかの内容判定**なので、
 * Unity の .prefab のように「その世界ではテキスト」なファイルが引っかかることがある
 * （バイナリシリアライズされた .prefab は本当にバイナリ）。10MB 超はユーザーが
 * 希望しても開かない（巨大な単一モデルは webview を不安定にするため）。
 *
 * ※ ファイル内容はログに出さない（会社データ保護）。表示のみ。
 */
export function BrowseTextViewer({
  path,
  ref,
  fileSource = gitBrowseFileSource,
}: {
  path: string;
  ref?: Ref<BrowseTextViewerHandle>;
  fileSource?: BrowseFileSource;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const surfaceRef = useRef<MonacoDiffSurface | null>(null);
  const diffLanguage = useAppStore((s) => s.diffLanguage);
  const selectBrowseFile = useAppStore((s) => s.selectBrowseFile);
  // クエリキーには必ず repoPath を含める（リポジトリに紐づくクエリの不変条件）。
  // 含めないと、別リポジトリの同じ相対パスが同一キャッシュを共有してしまう。
  const repoPath = useWorkspaceRoot();
  const viewerFocusRequest = useAppStore((s) => s.viewerFocusRequest);
  const pendingViewerLine = useAppStore((s) => s.pendingViewerLine);
  const clearPendingViewerLine = useAppStore((s) => s.clearPendingViewerLine);
  const recordBrowseCursor = useAppStore((s) => s.recordBrowseCursor);

  // 「それでも開く」を押したか。ファイルを切り替えたら解除する（毎回確認する）。
  const [forceText, setForceText] = useState(false);
  const markdown = isMarkdownPath(path);
  const [markdownMode, setMarkdownMode] = useState<"source" | "preview">("preview");
  useEffect(() => {
    setForceText(false);
    setMarkdownMode("preview");
  }, [path]);

  const query = useQuery({
    queryKey: browseQueryKey(["browseFileContent", repoPath, path, forceText], fileSource),
    queryFn: () => {
      // 重いファイルを開いた直後のクラッシュを追えるよう足跡を残す。
      breadcrumb(forceText ? "openFileForceText" : "openFile", path);
      return forceText
        ? fileSource.fileContentForceText(path, WORKDIR)
        : fileSource.fileContent(path, WORKDIR);
    },
  });

  // 中身が省略されている＝そのままでは表示できないファイル。
  const needsTextDecision = !forceText && Boolean(query.data && (query.data.isBinary || query.data.omitted));
  const sizeQuery = useQuery({
    queryKey: browseQueryKey(["fileSize", repoPath, path, WORKDIR], fileSource),
    queryFn: () => fileSource.fileSize(path, WORKDIR),
    enabled: needsTextDecision,
  });
  // Match FORCE_TEXT_MAX_BYTES in the Git backend.
  const tooLarge = (typeof sizeQuery.data === "number" && sizeQuery.data > 10 * 1024 * 1024)
    || (forceText && Boolean(query.data?.omitted));
  const needsConfirm = needsTextDecision && !tooLarge;
  const showEditor = !needsConfirm && !tooLarge;
  const showMarkdownPreview = markdown && markdownMode === "preview" && pendingViewerLine === null;
  const sourceVisible = showEditor && !showMarkdownPreview;

  useImperativeHandle(ref, () => ({
    getSelection: () => showEditor && query.data && !query.isError
      ? surfaceRef.current?.getSelection() ?? null
      : null,
  }), [showEditor, query.data, query.isError]);

  // マウント時に 1 度だけサーフェスを生成、アンマウントで dispose。
  useEffect(() => {
    const surface = new MonacoDiffSurface();
    surfaceRef.current = surface;
    if (containerRef.current) surface.mount(containerRef.current);
    return () => {
      surface.dispose();
      surfaceRef.current = null;
    };
  }, []);

  // 内容が来たら read-only で表示。読み込み中/失敗はプレースホルダ。
  // 確認待ち/サイズ超過のときは Monaco を触らない（下の案内を出す）。
  useEffect(() => {
    const surface = surfaceRef.current;
    if (!surface || !showEditor) return;
    if (query.isError) {
      surface.showEmpty(tr("browseTextViewer.couldNotOpenFile", path));
      return;
    }
    if (!query.data) {
      surface.showEmpty(tr("app.loading"));
      return;
    }
    surface.showFile(query.data, {
      readOnly: true,
      languageId: resolveOverrideLanguage(diffLanguage),
    });
    if (sourceVisible) focusWhenPreviewIsActive(containerRef.current, () => surface.focus());
  }, [query.data, query.isError, path, diffLanguage, showEditor]);

  // このファイルを離れる直前のカーソル行を履歴に記録する。マウスの「戻る」で
  // 戻ってきたときに、読んでいた場所へ復帰できるようにするため。
  // cleanup で読むのがポイント（path が変わる直前＝まだ前のファイルを表示している時点）。
  useEffect(() => {
    const surface = surfaceRef.current;
    return () => {
      const line = surface?.getCursorLine() ?? null;
      if (line !== null) recordBrowseCursor(path, line);
    };
  }, [path, recordBrowseCursor]);

  // ファイル内容検索（Ctrl+Shift+F）のヒットから開いた場合、その行へジャンプする。
  // 中身が描画された後でないと reveal が効かないので、データ到着を待ってから
  // 次フレームで実行し、済んだら要求を消費する（同じ行に何度も飛ばない）。
  useEffect(() => {
    if (pendingViewerLine === null) return;
    if (!sourceVisible || !query.data) return;
    const surface = surfaceRef.current;
    if (!surface) return;
    if (markdown) setMarkdownMode("source");
    const id = requestAnimationFrame(() => {
      surface.revealLine(pendingViewerLine);
      clearPendingViewerLine();
    });
    return () => cancelAnimationFrame(id);
  }, [pendingViewerLine, sourceVisible, query.data, clearPendingViewerLine, markdown]);

  // Ctrl+P で開いた直後など、フォーカス要求が来たらエディタにフォーカスする。
  // Monaco の Ctrl+F はエディタがフォーカスされていないと効かないため。
  // 中身が出てから（showFile 後）でないと focus が乗らないので、表示条件と
  // データ到着も依存に含める。要求カウンタが 0 の初回は何もしない。
  useEffect(() => {
    if (viewerFocusRequest === 0) return;
    if (!sourceVisible || !query.data) return;
    const surface = surfaceRef.current;
    if (!surface) return;
    // showFile と同じ tick でのフォーカスはレイアウト確定前で落ちることがあるため、
    // 次フレームに回す。
    const id = requestAnimationFrame(() => surface.focus());
    return () => cancelAnimationFrame(id);
  }, [viewerFocusRequest, sourceVisible, query.data]);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {/* 構文ハイライト言語オーバーライド。現在は非表示（SHOW_LANGUAGE_PICKER=false）。
          非表示のときは行ごと出さない（空のバーだけが残って高さを食うのを防ぐ）。
          理由は LanguagePicker.tsx 参照。 */}
      {SHOW_LANGUAGE_PICKER && (
        <div className="flex items-center justify-end gap-2 border-b border-base-300 px-2 py-1 text-xs">
          <span className="opacity-60">{tr("browseTextViewer.syntax")}</span>
          <LanguagePicker />
        </div>
      )}

      {markdown && (
        <div className="flex shrink-0 items-center gap-1 border-b border-base-300 px-2 py-1 text-xs">
          <button type="button" className={`btn btn-xs ${showMarkdownPreview ? "btn-primary" : "btn-ghost border border-base-300"}`}
            aria-pressed={showMarkdownPreview} onClick={() => setMarkdownMode("preview")}>{tr("browseTextViewer.preview")}</button>
          <button type="button" className={`btn btn-xs ${!showMarkdownPreview ? "btn-primary" : "btn-ghost border border-base-300"}`}
            aria-pressed={!showMarkdownPreview} onClick={() => setMarkdownMode("source")}>{tr("browseTextViewer.source")}</button>
        </div>
      )}

      {needsConfirm && (
        <div className="flex min-h-0 flex-1 items-center justify-center p-4">
          <div className="flex max-w-md flex-col gap-3 rounded-md border border-base-300 bg-base-200/40 p-4 text-sm">
            <p className="font-semibold">{tr("browseTextViewer.thisFileCannotBeDisplayedNormally")}</p>
            <p className="text-xs opacity-70">
              {query.data?.isBinary
                ? tr("browseTextViewer.theContentContainsBytesThatLook")
                : tr("browseTextViewer.automaticDisplaySkippedBecauseTheFile")}
              <br />
              {tr("browseTextViewer.ifYouExpectReadableTextAs")}
            </p>
            <p className="break-all font-mono text-xs opacity-60">{path}</p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                className="btn btn-sm btn-primary"
                disabled={sizeQuery.isFetching}
                onClick={() => setForceText(true)}
              >
                {sizeQuery.isFetching ? tr("browseTextViewer.checkingSize") : tr("browseTextViewer.openAsText")}
              </button>
            </div>
          </div>
        </div>
      )}

      {tooLarge && (
        <div className="flex min-h-0 flex-1 items-center justify-center p-4">
          <div className="flex max-w-md flex-col gap-2 rounded-md border border-warning/50 bg-warning/10 p-4 text-sm">
            <p className="font-semibold">{tr("browseTextViewer.fileTooLargeToOpen")}</p>
            <p className="text-xs opacity-70">
              {tr("browseTextViewer.theBuiltInTextViewerLimit")}
            </p>
            <p className="break-all font-mono text-xs opacity-60">{path}</p>
          </div>
        </div>
      )}

      {showMarkdownPreview && showEditor && (
        query.isError ? (
          <div className="flex min-h-0 flex-1 items-center justify-center p-4 text-xs text-error">{tr("browseTextViewer.couldNotOpenFile2")}</div>
        ) : query.data ? (
          <MarkdownPreview text={query.data.text} path={path} onSelectLink={selectBrowseFile} />
        ) : (
          <div className="flex min-h-0 flex-1 items-center justify-center p-4 text-xs opacity-70">{tr("app.loading")}</div>
        )
      )}

      {/* Monaco のコンテナは常にマウントしたままにし、確認中は隠すだけにする
          （mount/unmount を繰り返すとサーフェスの再生成コストがかかるため）。 */}
      <div
        ref={containerRef}
        tabIndex={sourceVisible && query.data ? -1 : undefined}
        data-workspace-entry={sourceVisible && query.data ? "preferred" : undefined}
        onFocus={(event) => {
          if (event.target === event.currentTarget) surfaceRef.current?.focus();
        }}
        className={
          sourceVisible ? "relative min-h-0 min-w-0 flex-1" : "pointer-events-none absolute h-0 w-0 overflow-hidden opacity-0"
        }
      />
    </div>
  );
}
